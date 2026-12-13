import { narrationEnabled } from "./instance";
import { deleteServiceJob } from "./narration-service";
import type { ServerContext } from "./types";
import { nowIso } from "./utils";

type CleanupRow = {
  service_job_id: string;
  attempt_count: number;
};

export async function runOneNarrationCleanup(env: ServerContext): Promise<boolean> {
  if (!narrationEnabled(env)) return false;
  const row = env.DB.get<CleanupRow>(
    `
      SELECT service_job_id, attempt_count
      FROM narration_cleanup_jobs
      WHERE next_attempt_at <= ?
      ORDER BY next_attempt_at, service_job_id
      LIMIT 1
    `,
    nowIso(),
  );
  if (!row) return false;

  try {
    await deleteServiceJob(env, row.service_job_id);
    env.DB.run("DELETE FROM narration_cleanup_jobs WHERE service_job_id = ?", row.service_job_id);
  } catch {
    const delaySeconds = Math.min(60 * 60, 30 * 2 ** Math.min(row.attempt_count, 7));
    env.DB.run(
      `
        UPDATE narration_cleanup_jobs
        SET attempt_count = attempt_count + 1, next_attempt_at = ?
        WHERE service_job_id = ?
      `,
      new Date(Date.now() + delaySeconds * 1000).toISOString(),
      row.service_job_id,
    );
  }
  return true;
}
