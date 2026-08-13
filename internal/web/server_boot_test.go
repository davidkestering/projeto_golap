package web

import (
	"net/http"
	"testing"

	"cubodw/internal/config"
)

// O motor não tem autenticação: sobe sem segredo/usuário e não expõe rotas de
// login. Estes testes travam esse contrato.

func TestBootSemAuth(t *testing.T) {
	if _, err := NewServer(config.Config{HTTPAddr: ":0", ConnectionName: "foodmart"}); err != nil {
		t.Fatalf("boot não deveria exigir configuração de auth: %v", err)
	}
}

func TestRotasDeLoginNaoExistem(t *testing.T) {
	ts := newTestServer(t)
	defer ts.Close()

	for _, path := range []string{"/saiku/api/auth/me", "/saiku/api/auth/login", "/saiku/api/auth/register", "/saiku/api/auth/logout"} {
		resp, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("%s: status = %d, quero 404 (rota removida)", path, resp.StatusCode)
		}
	}
}

// Sem middleware, um cliente anônimo alcança as rotas antes restritas a admin.
func TestEndpointsAbertosSemCookie(t *testing.T) {
	ts := newTestServer(t)
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/saiku/api/info")
	if err != nil {
		t.Fatalf("GET /saiku/api/info: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("info: status = %d, quero 200", resp.StatusCode)
	}

	resp2, _ := postSchema(ts.URL, "/saiku/api/schemas", testCubeYAML)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusCreated {
		t.Errorf("POST /saiku/api/schemas anônimo: status = %d, quero 201", resp2.StatusCode)
	}
}
