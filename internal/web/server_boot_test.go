package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"cubodw/internal/config"
)

// Estes testes travam as garantias de segurança no boot: com autenticação
// ligada, o servidor recusa subir sem um segredo de sessão forte e sem uma
// senha de admin — evitando o antigo admin/admin e o segredo público de dev.

func TestBootFailsWithoutAuthSecret(t *testing.T) {
	// Auth ligada, sem secret, fora de DevMode → boot deve falhar.
	_, err := NewServer(config.Config{
		HTTPAddr: ":0", ConnectionName: "foodmart",
		AuthEnabled: true, AdminPassword: "s3nha-forte",
	})
	if err == nil {
		t.Fatal("esperava falha de boot sem CUBODW_AUTH_SECRET")
	}
	if !strings.Contains(err.Error(), "CUBODW_AUTH_SECRET") {
		t.Errorf("erro inesperado: %v", err)
	}
}

func TestBootRejectsPublicDevSecret(t *testing.T) {
	// O segredo público de dev não vale em produção.
	_, err := NewServer(config.Config{
		HTTPAddr: ":0", ConnectionName: "foodmart",
		AuthEnabled: true, AuthSecret: devSecret, AdminPassword: "s3nha-forte",
	})
	if err == nil {
		t.Fatal("esperava falha de boot com o segredo público de dev")
	}
}

func TestBootFailsWithoutAdminPassword(t *testing.T) {
	// Auth ligada, secret ok, sem usuários e sem senha de admin → boot falha.
	_, err := NewServer(config.Config{
		HTTPAddr: ":0", ConnectionName: "foodmart",
		AuthEnabled: true, AuthSecret: "um-segredo-de-producao-bem-longo",
	})
	if err == nil {
		t.Fatal("esperava falha de boot sem CUBODW_ADMIN_PASSWORD")
	}
	if !strings.Contains(err.Error(), "CUBODW_ADMIN_PASSWORD") {
		t.Errorf("erro inesperado: %v", err)
	}
}

func TestBootSucceedsWithSecretAndAdmin(t *testing.T) {
	// Config de produção válida: sobe e o admin definido consegue logar.
	s, err := NewServer(config.Config{
		HTTPAddr: ":0", ConnectionName: "foodmart",
		AuthEnabled: true, AuthSecret: "um-segredo-de-producao-bem-longo",
		AdminUser: "chefe", AdminPassword: "s3nha-forte",
	})
	if err != nil {
		t.Fatalf("boot deveria suceder: %v", err)
	}
	ts := httptest.NewServer(s.http.Handler)
	defer ts.Close()

	resp, _ := http.Post(ts.URL+"/saiku/api/auth/login", "application/json",
		strings.NewReader(`{"username":"chefe","password":"s3nha-forte"}`))
	var body map[string]any
	json.NewDecoder(resp.Body).Decode(&body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || body["role"] != "admin" {
		t.Fatalf("login do admin definido falhou: %d %v", resp.StatusCode, body)
	}

	// admin/admin NÃO deve existir nesta config de produção.
	resp, _ = http.Post(ts.URL+"/saiku/api/auth/login", "application/json",
		strings.NewReader(`{"username":"admin","password":"admin"}`))
	resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		t.Fatal("admin/admin não deveria existir fora do DevMode")
	}
}

func TestBootDisabledAuthNeedsNoSecret(t *testing.T) {
	// Com auth desligada, nenhum segredo/admin é exigido.
	if _, err := NewServer(config.Config{HTTPAddr: ":0", ConnectionName: "foodmart"}); err != nil {
		t.Fatalf("auth desligada não deveria exigir secret: %v", err)
	}
}
