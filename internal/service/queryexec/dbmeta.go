package queryexec

import (
	"context"
	"fmt"
)

// TableInfo descreve uma tabela ou view visível na conexão — insumo do
// construtor visual de cubos.
type TableInfo struct {
	Schema string `json:"schema"`
	Name   string `json:"name"`
	Type   string `json:"type"` // "table" | "view"
}

// ColumnInfo descreve uma coluna de tabela/view, com a dica de papel sugerido
// (numérica ⇒ candidata a medida).
type ColumnInfo struct {
	Name     string `json:"name"`
	DataType string `json:"dataType"`
	Numeric  bool   `json:"numeric"`
}

// numericTypes são os tipos do information_schema tratados como métricos.
var numericTypes = map[string]bool{
	"smallint": true, "integer": true, "bigint": true, "numeric": true,
	"real": true, "double precision": true, "money": true, "decimal": true,
}

// ListTables enumera tabelas e views dos schemas de usuário via
// information_schema (consulta específica de Postgres — o runtime do engine).
func (s *Service) ListTables(ctx context.Context) ([]TableInfo, error) {
	if s.pool == nil {
		return nil, fmt.Errorf("sem conexão de banco")
	}
	q := `
		SELECT table_schema, table_name,
		       CASE WHEN table_type = 'VIEW' THEN 'view' ELSE 'table' END
		FROM information_schema.tables
		WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
		  AND table_type IN ('BASE TABLE', 'VIEW')`
	args := []any{}
	if len(s.metaSchemas) > 0 {
		q += ` AND table_schema = ANY($1)`
		args = append(args, s.metaSchemas)
	}
	q += ` ORDER BY table_schema, table_name`
	rows, err := s.pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TableInfo
	for rows.Next() {
		var t TableInfo
		if err := rows.Scan(&t.Schema, &t.Name, &t.Type); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ListColumns enumera as colunas de uma tabela/view (ordem física), marcando as
// numéricas como candidatas a medida.
func (s *Service) ListColumns(ctx context.Context, schema, table string) ([]ColumnInfo, error) {
	if s.pool == nil {
		return nil, fmt.Errorf("sem conexão de banco")
	}
	if len(s.metaSchemas) > 0 {
		ok := false
		for _, m := range s.metaSchemas {
			if m == schema {
				ok = true
				break
			}
		}
		if !ok {
			return nil, fmt.Errorf("schema %q fora de CUBODW_META_SCHEMAS", schema)
		}
	}
	rows, err := s.pool.Query(ctx, `
		SELECT column_name, data_type
		FROM information_schema.columns
		WHERE table_schema = $1 AND table_name = $2
		ORDER BY ordinal_position`, schema, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ColumnInfo
	for rows.Next() {
		var c ColumnInfo
		if err := rows.Scan(&c.Name, &c.DataType); err != nil {
			return nil, err
		}
		c.Numeric = numericTypes[c.DataType]
		out = append(out, c)
	}
	return out, rows.Err()
}
