// Secrets aren't captured by `wrangler types`, so declare them here. TypeScript
// merges this into the generated Env interface.
interface Env {
  /** Optional Grafana Loki credentials — see docs/MONITORING.md. */
  GRAFANA_LOKI?: string
}
