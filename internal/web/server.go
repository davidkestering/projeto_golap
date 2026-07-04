// Package web expõe o servidor HTTP do motor.
//
// Na Fase 0 ele oferece apenas saúde/prontidão e um endpoint de info. As
// surfaces de descoberta de metadados e execução de MDX serão adicionadas nas
// fases seguintes, montadas sob /saiku/api/* para compatibilidade futura com a
// UI do Saiku.
package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"cubodw/internal/auth"
	"cubodw/internal/config"
	"cubodw/internal/demo"
	"cubodw/internal/engine/metadata"
	"cubodw/internal/engine/schema/mondrian"
	"cubodw/internal/engine/schema/yaml"
	"cubodw/internal/service/discover"
	"cubodw/internal/service/queryexec"
	"cubodw/internal/version"
)

// Server encapsula o HTTP server, o pool de conexões e os serviços.
type Server struct {
	cfg      config.Config
	pool     *pgxpool.Pool
	http     *http.Server
	log      *slog.Logger
	discover *discover.Service
	exec     *queryexec.Service
}

// NewServer constrói o servidor: carrega o schema (config ou demo embutido),
// monta o serviço de descoberta e, se houver DSN, cria o pool de Postgres
// (a conectividade só é exercida em /ready).
func NewServer(cfg config.Config) (*Server, error) {
	log := slog.Default()

	schema, err := loadSchema(cfg.SchemaPath)
	if err != nil {
		return nil, err
	}
	log.Info("schema carregado", "name", schema.Name, "cubos", len(schema.Cubes))

	var pool *pgxpool.Pool
	if cfg.PostgresDSN != "" {
		p, err := pgxpool.New(context.Background(), cfg.PostgresDSN)
		if err != nil {
			return nil, err
		}
		pool = p
	}

	s := &Server{
		cfg:      cfg,
		pool:     pool,
		log:      log,
		discover: discover.New(cfg.ConnectionName, schema),
	}

	exec := queryexec.New(pool, cfg.CacheSize)
	s.exec = exec

	// Gerenciador de cubos: carrega schemas persistidos em CUBODW_SCHEMAS_DIR.
	schemasA, schemaWarns := newSchemasAPI(s.discover, cfg.SchemasDir)
	for _, warn := range schemaWarns {
		log.Warn("schema não carregado", "erro", warn)
	}

	store, err := auth.NewStore(cfg.UsersFile)
	if err != nil {
		return nil, err
	}
	secret, err := resolveSecret(cfg, log)
	if err != nil {
		return nil, err
	}
	if err := seedAdmin(cfg, store, log); err != nil {
		return nil, err
	}
	authA := &authAPI{store: store, secret: secret, enabled: cfg.AuthEnabled}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /ready", s.handleReady)
	mux.HandleFunc("GET /saiku/api/info", s.handleInfo)
	mux.HandleFunc("GET /saiku/api/cache", s.handleCacheStats)
	mux.HandleFunc("POST /saiku/api/cache/clear", s.handleCacheClear)
	authA.register(mux)
	schemasA.register(mux)
	(&discoverAPI{svc: s.discover}).register(mux)
	(&queryAPI{discover: s.discover, exec: exec}).register(mux)
	(&mdxAPI{discover: s.discover, exec: exec}).register(mux)
	(&aiAPI{discover: s.discover, exec: exec}).register(mux)
	registerUI(mux)

	s.http = &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           authA.middleware(mux),
		ReadHeaderTimeout: 10 * time.Second,
	}
	if cfg.AuthEnabled {
		log.Info("autenticação ligada", "usersFile", cfg.UsersFile != "")
	}
	return s, nil
}

// Run inicia o servidor e bloqueia até o contexto ser cancelado, fazendo um
// shutdown gracioso.
func (s *Server) Run(ctx context.Context) error {
	errCh := make(chan error, 1)
	go func() {
		s.log.Info("motor HTTP iniciando", "addr", s.cfg.HTTPAddr, "db", s.pool != nil)
		errCh <- s.http.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if s.pool != nil {
			s.pool.Close()
		}
		s.log.Info("motor HTTP encerrando")
		return s.http.Shutdown(shutdownCtx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

// handleHealth é o probe de liveness: sempre 200 enquanto o processo responde.
func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// handleReady é o probe de readiness: verifica a conexão com o Postgres.
func (s *Server) handleReady(w http.ResponseWriter, r *http.Request) {
	if s.pool == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status": "no-db",
			"detail": "PG DSN não configurado (defina CUBODW_PG_DSN)",
		})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	if err := s.pool.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status": "db-unreachable",
			"error":  err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

// handleInfo devolve metadados básicos do serviço.
func (s *Server) handleInfo(w http.ResponseWriter, _ *http.Request) {
	hits, misses, size := s.exec.CacheStats()
	writeJSON(w, http.StatusOK, map[string]any{
		"name":       "cubodw-engine",
		"version":    version.Version,
		"engine":     "mondrian-go (em construção)",
		"connection": s.discover.Connection(),
		"schema":     s.discover.SchemaName(),
		"cubes":      len(s.discover.Cubes()),
		"cache":      map[string]any{"enabled": s.exec.CacheEnabled(), "hits": hits, "misses": misses, "size": size},
	})
}

// handleCacheStats devolve as métricas do cache de resultados.
func (s *Server) handleCacheStats(w http.ResponseWriter, _ *http.Request) {
	hits, misses, size := s.exec.CacheStats()
	total := hits + misses
	var ratio float64
	if total > 0 {
		ratio = float64(hits) / float64(total)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled": s.exec.CacheEnabled(), "hits": hits, "misses": misses,
		"size": size, "hitRatio": ratio,
	})
}

// handleCacheClear esvazia o cache de resultados.
func (s *Server) handleCacheClear(w http.ResponseWriter, _ *http.Request) {
	s.exec.CacheClear()
	writeJSON(w, http.StatusOK, map[string]string{"status": "cleared"})
}

// loadSchema carrega o schema do caminho indicado (.yml/.yaml = YAML; demais =
// Mondrian XML) ou, se vazio, o FoodMart embutido (demo).
func loadSchema(path string) (*metadata.Schema, error) {
	if path == "" {
		return demo.Schema()
	}
	switch {
	case strings.HasSuffix(path, ".yml"), strings.HasSuffix(path, ".yaml"):
		return yaml.LoadFile(path)
	case strings.HasSuffix(path, ".xml"):
		return mondrian.LoadFile(path)
	default:
		return nil, fmt.Errorf("schema %q: extensão não suportada (use .xml, .yml ou .yaml)", path)
	}
}

// devSecret é o segredo de assinatura usado apenas em DevMode. Por ser público
// (está no código-fonte), é recusado em produção.
const devSecret = "cubodw-dev-secret-change-me"

// resolveSecret devolve o segredo HMAC das sessões, exigindo-o em produção.
// Com auth ligada e fora de DevMode, um segredo vazio (ou igual ao segredo de
// dev público) aborta o boot em vez de degradar silenciosamente a segurança.
func resolveSecret(cfg config.Config, log *slog.Logger) ([]byte, error) {
	if !cfg.AuthEnabled {
		return []byte(devSecret), nil // irrelevante: middleware desligado
	}
	secret := strings.TrimSpace(cfg.AuthSecret)
	if secret == "" || secret == devSecret {
		if !cfg.DevMode {
			return nil, fmt.Errorf("CUBODW_AUTH_SECRET ausente ou inseguro: defina um segredo forte para assinar as sessões (ou CUBODW_DEV_MODE=true em desenvolvimento)")
		}
		log.Warn("modo dev: usando CUBODW_AUTH_SECRET de desenvolvimento — INSEGURO para produção")
		return []byte(devSecret), nil
	}
	return []byte(secret), nil
}

// seedAdmin semeia o admin inicial quando o store está vazio. Em produção exige
// CUBODW_ADMIN_PASSWORD (falha se ausente); em DevMode cai para admin/admin.
func seedAdmin(cfg config.Config, store *auth.Store, log *slog.Logger) error {
	if !cfg.AuthEnabled || !store.IsEmpty() {
		return nil
	}
	user := cfg.AdminUser
	if user == "" {
		user = "admin"
	}
	pass := cfg.AdminPassword
	if pass == "" {
		if !cfg.DevMode {
			return fmt.Errorf("auth ligada e sem usuários: defina CUBODW_ADMIN_PASSWORD para criar o admin inicial (ou CUBODW_DEV_MODE=true em desenvolvimento)")
		}
		pass = "admin"
		log.Warn("modo dev: criando admin com senha padrão — troque em produção via CUBODW_ADMIN_PASSWORD", "user", user)
	}
	if err := store.Register(user, pass, auth.RoleAdmin); err != nil {
		return fmt.Errorf("criando admin inicial: %w", err)
	}
	log.Info("admin inicial criado", "user", user)
	return nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
