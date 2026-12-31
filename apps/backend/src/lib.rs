//! The tools server: the MCP endpoint that agent loops call to take one step at a time, the step runner that runs a
//! station and reports it through the core's rules, the stand-in stations, and the commands. It is an app: it connects
//! `axoflow-pipeline` (the rules), `axoflow-db` (the store), `axoflow-resume` (reading and scoring), `axoflow-storage` (the
//! files), `axoflow-worker-client` (the browser that fills forms), `axoflow-langfuse` (traces) and `axoflow-reporting`
//! (errors and page views). It also serves the dashboard and its accounts. See `docs/adr/0036-job-leases.md` and
//! `docs/adr/0037-tools-server-and-grpc.md`.

pub mod access;
mod accounts;
pub mod answers;
mod apply_queue;
mod approvals;
pub mod commands;
pub mod dashboard;
mod delegated;
pub mod files;
pub mod fill;
mod form_loop;
pub mod http;
mod list_answer;
pub mod move_resumes;
pub mod password;
pub mod profile;
pub mod pull;
mod pull_start;
pub mod reports;
pub mod resume;
pub mod runner;
mod scores;
pub mod scoring;
pub mod seed_test_env;
pub mod server;
pub mod session;
pub mod settings;
pub mod stations;
mod take_over;
pub mod test_jobs;
pub mod tools;
pub mod tracing;
mod writes;
pub mod writing;
