package sql

import (
	"fmt"
	"strings"

	"cubodw/internal/engine/metadata"
	"cubodw/internal/engine/query"
)

// BuildLevelMembers gera SELECT DISTINCT sobre a TABELA DE DIMENSÃO para
// enumerar todos os membros de um nível (independente de existirem fatos), com
// filtros de ancestrais/restrição aplicados sobre colunas da mesma tabela.
//
// É a base da semântica "mostrar todos os membros" (vs. NON EMPTY, que enumera
// pelo fato). Não suporta níveis em snowflake (tabela do nível != tabela da
// hierarquia).
func BuildLevelMembers(d Dialect, cube *metadata.Cube, ref query.LevelRef, filters []query.Filter) (*Statement, error) {
	dim, hier, lvl, err := resolveLevel(cube, ref)
	if err != nil {
		return nil, err
	}
	if hier.Table.Table == "" {
		if dim.ForeignKey != "" {
			return nil, fmt.Errorf("dimensão %q usa Join/snowflake — enumeração via dimensão não suportada", dim.Name)
		}
		// Dimensão degenerada (coluna da própria fato): enumera pelo fato.
		return buildDegenerateMembers(d, cube, dim, hier, lvl, filters)
	}
	if lvl.Table != "" && lvl.Table != hier.Table.Table {
		return nil, fmt.Errorf("nível %q em tabela %q (snowflake) — enumeração via dimensão não suportada", lvl.Name, lvl.Table)
	}
	alias := dim.Name
	colExpr := d.QuoteIdent(alias) + "." + d.QuoteIdent(lvl.DisplayColumn())

	st := &Statement{
		Columns: []query.Column{{Name: lvl.Name, UniqueName: lvl.UniqueName(dim, hier), Kind: "level"}},
	}

	var where []string
	for _, f := range filters {
		_, fh, fl, err := resolveLevel(cube, query.LevelRef{Dimension: f.Dimension, Hierarchy: f.Hierarchy, Level: f.Level})
		if err != nil {
			return nil, err
		}
		// Só filtros cujas colunas estão na MESMA tabela da dimensão.
		if fh.Table.Table != hier.Table.Table {
			continue
		}
		clause, args := d.InClause(d.QuoteIdent(alias)+"."+d.QuoteIdent(fl.Column), f.Members, len(st.Args))
		where = append(where, clause)
		st.Args = append(st.Args, args...)
	}

	var b strings.Builder
	b.WriteString("SELECT DISTINCT ")
	b.WriteString(colExpr)
	b.WriteString("\nFROM ")
	b.WriteString(relationSQL(d, hier.Table))
	b.WriteString(" AS ")
	b.WriteString(d.QuoteIdent(alias))
	if len(where) > 0 {
		b.WriteString("\nWHERE ")
		b.WriteString(strings.Join(where, " AND "))
	}
	b.WriteString("\nORDER BY 1")

	st.SQL = b.String()
	return st, nil
}

// buildDegenerateMembers enumera os membros de um nível de dimensão degenerada
// via SELECT DISTINCT na própria tabela fato. Filtros de outras dimensões
// degeneradas (colunas na mesma fato) são aplicados; filtros em dimensões com
// tabela própria são ignorados (mesma regra de "mesma tabela" do caminho normal).
func buildDegenerateMembers(d Dialect, cube *metadata.Cube, dim *metadata.Dimension, hier *metadata.Hierarchy, lvl *metadata.Level, filters []query.Filter) (*Statement, error) {
	colExpr := d.QuoteIdent(factAlias) + "." + d.QuoteIdent(lvl.DisplayColumn())

	st := &Statement{
		Columns: []query.Column{{Name: lvl.Name, UniqueName: lvl.UniqueName(dim, hier), Kind: "level"}},
	}

	var where []string
	for _, f := range filters {
		fdim, fh, fl, err := resolveLevel(cube, query.LevelRef{Dimension: f.Dimension, Hierarchy: f.Hierarchy, Level: f.Level})
		if err != nil {
			return nil, err
		}
		if fh.Table.Table != "" || fdim.ForeignKey != "" {
			continue // coluna fora da fato
		}
		clause, args := d.InClause(d.QuoteIdent(factAlias)+"."+d.QuoteIdent(fl.Column), f.Members, len(st.Args))
		where = append(where, clause)
		st.Args = append(st.Args, args...)
	}

	var b strings.Builder
	b.WriteString("SELECT DISTINCT ")
	b.WriteString(colExpr)
	b.WriteString("\nFROM ")
	b.WriteString(relationSQL(d, cube.Fact))
	b.WriteString(" AS ")
	b.WriteString(d.QuoteIdent(factAlias))
	if len(where) > 0 {
		b.WriteString("\nWHERE ")
		b.WriteString(strings.Join(where, " AND "))
	}
	b.WriteString("\nORDER BY 1")

	st.SQL = b.String()
	return st, nil
}
