package web

import (
	"net/http"

	"cubodw/internal/service/queryexec"
)

// dbmetaAPI expõe os metadados do banco conectado (tabelas/views e colunas)
// para o construtor visual de cubos da UI. Rotas abertas (o motor não tem
// autenticação) — são o insumo de criação de cubos.
type dbmetaAPI struct {
	exec *queryexec.Service
}

func (a *dbmetaAPI) register(mux *http.ServeMux) {
	mux.HandleFunc("GET /saiku/api/db/tables", a.handleTables)
	mux.HandleFunc("GET /saiku/api/db/columns", a.handleColumns)
}

func (a *dbmetaAPI) handleTables(w http.ResponseWriter, r *http.Request) {
	if !a.exec.HasDB() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sem conexão de banco"})
		return
	}
	tables, err := a.exec.ListTables(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, tables)
}

func (a *dbmetaAPI) handleColumns(w http.ResponseWriter, r *http.Request) {
	if !a.exec.HasDB() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "sem conexão de banco"})
		return
	}
	schema := r.URL.Query().Get("schema")
	table := r.URL.Query().Get("table")
	if schema == "" || table == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "informe schema e table"})
		return
	}
	cols, err := a.exec.ListColumns(r.Context(), schema, table)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if len(cols) == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "tabela/view não encontrada"})
		return
	}
	writeJSON(w, http.StatusOK, cols)
}
