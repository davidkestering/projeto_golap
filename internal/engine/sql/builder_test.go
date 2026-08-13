package sql_test

import (
	"strings"
	"reflect"
	"testing"

	"cubodw/internal/demo"
	"cubodw/internal/engine/metadata"
	"cubodw/internal/engine/query"
	enginesql "cubodw/internal/engine/sql"
)

func salesCube(t *testing.T) *metadata.Cube {
	t.Helper()
	s, err := demo.Schema()
	if err != nil {
		t.Fatalf("demo.Schema: %v", err)
	}
	c, ok := s.FindCube("Sales")
	if !ok {
		t.Fatal("cubo Sales ausente")
	}
	return c
}

func TestBuildSimpleAggregation(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Time", Level: "Year"}},
		Measures: []string{"Unit Sales"},
	}
	st, err := enginesql.Build(enginesql.Postgres{}, c, q)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := `SELECT "Time"."the_year", sum("f"."unit_sales")::float8
FROM "sales_fact_1997" AS "f"
JOIN "time_by_day" AS "Time" ON "f"."time_id" = "Time"."time_id"
GROUP BY "Time"."the_year"
ORDER BY 1
LIMIT 10000`
	if st.SQL != want {
		t.Errorf("SQL inesperada:\n--- got ---\n%s\n--- want ---\n%s", st.SQL, want)
	}
	if len(st.Columns) != 2 || st.Columns[0].Kind != "level" || st.Columns[1].Kind != "measure" {
		t.Errorf("colunas inesperadas: %+v", st.Columns)
	}
}

func TestBuildWithFilter(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Measures: []string{"Unit Sales"},
		Filters:  []query.Filter{{Dimension: "Customers", Level: "Country", Members: []string{"USA"}}},
	}
	st, err := enginesql.Build(enginesql.Postgres{}, c, q)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	want := `SELECT sum("f"."unit_sales")::float8
FROM "sales_fact_1997" AS "f"
JOIN "customer" AS "Customers" ON "f"."customer_id" = "Customers"."customer_id"
WHERE ("Customers"."country")::text = ANY($1)`
	if st.SQL != want {
		t.Errorf("SQL inesperada:\n--- got ---\n%s\n--- want ---\n%s", st.SQL, want)
	}
	if len(st.Args) != 1 || !reflect.DeepEqual(st.Args[0], []string{"USA"}) {
		t.Errorf("args inesperados: %#v", st.Args)
	}
}

func TestBuildPaginationLimitOffset(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Time", Level: "Year"}},
		Measures: []string{"Unit Sales"},
		Limit:    50,
		Offset:   100,
	}
	st, err := enginesql.Build(enginesql.Postgres{}, c, q)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if !contains(st.SQL, "LIMIT 50 OFFSET 100") {
		t.Errorf("esperava LIMIT/OFFSET explícitos: %s", st.SQL)
	}
}

func TestBuildLimitCappedAtMaxRows(t *testing.T) {
	c := salesCube(t)
	// Limit acima do teto deve ser rebaixado para MaxRows.
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Time", Level: "Year"}},
		Measures: []string{"Unit Sales"},
		Limit:    99999999,
	}
	st, err := enginesql.Build(enginesql.Postgres{}, c, q)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if !contains(st.SQL, "LIMIT 10000") {
		t.Errorf("esperava teto LIMIT 10000, veio: %s", st.SQL)
	}
}

func TestBuildSnowflakeRejected(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Product", Level: "Product Family"}},
		Measures: []string{"Unit Sales"},
	}
	if _, err := enginesql.Build(enginesql.Postgres{}, c, q); err == nil {
		t.Fatal("esperava erro para dimensão snowflake (Product/Join)")
	}
}

func TestBuildUnknownMeasure(t *testing.T) {
	c := salesCube(t)
	q := query.Query{Cube: "Sales", Measures: []string{"Inexistente"}}
	if _, err := enginesql.Build(enginesql.Postgres{}, c, q); err == nil {
		t.Fatal("esperava erro para medida inexistente")
	}
}

func TestBuildOrderByMeasureAndLevel(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Time", Level: "Year"}, {Dimension: "Gender", Level: "Gender"}},
		Measures: []string{"Unit Sales", "Store Sales"},
		Order: []query.Sort{
			{Measure: "Store Sales", Desc: true},
			{Dimension: "Gender", Level: "Gender"},
		},
	}
	st, err := enginesql.Build(enginesql.Postgres{}, c, q)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	// Store Sales é a 4ª coluna (posição 4 DESC); Gender é a 2ª; Year (1) entra
	// no fim para estabilidade.
	if !strings.Contains(st.SQL, "ORDER BY 4 DESC, 2, 1") {
		t.Errorf("ORDER BY inesperado na SQL:\n%s", st.SQL)
	}
}

func TestBuildOrderByRejectsUnknownKey(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Time", Level: "Year"}},
		Measures: []string{"Unit Sales"},
		Order:    []query.Sort{{Measure: "Inexistente"}},
	}
	if _, err := enginesql.Build(enginesql.Postgres{}, c, q); err == nil {
		t.Fatal("esperava erro para chave de ordenação fora da consulta")
	}
}

func TestBuildOrderByUnselectedKeys(t *testing.T) {
	c := salesCube(t)
	q := query.Query{
		Cube:     "Sales",
		Rows:     []query.LevelRef{{Dimension: "Gender", Level: "Gender"}},
		Measures: []string{"Unit Sales"},
		Order: []query.Sort{
			{Dimension: "Time", Level: "Year"},          // nível fora do eixo → min()
			{Measure: "Store Sales", Desc: true},        // medida fora do SELECT → expressão
		},
	}
	st, err := enginesql.Build(enginesql.Postgres{}, c, q)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}
	if !strings.Contains(st.SQL, `ORDER BY min("Time"."the_year"), sum("f"."store_sales")::float8 DESC, 1`) {
		t.Errorf("ORDER BY inesperado:\n%s", st.SQL)
	}
	// o JOIN da dimensão Time entra só por causa da ordenação
	if !strings.Contains(st.SQL, `JOIN "time_by_day" AS "Time"`) {
		t.Errorf("JOIN de Time ausente:\n%s", st.SQL)
	}
	// e a coluna não entra no SELECT/GROUP BY
	if strings.Contains(st.SQL, `GROUP BY "Gender"."gender", "Time"`) {
		t.Errorf("nível de ordenação vazou para o GROUP BY:\n%s", st.SQL)
	}
}
