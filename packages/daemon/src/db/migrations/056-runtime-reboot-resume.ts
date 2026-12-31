export const migration056 = {
  version: 56,
  name: 'runtime-reboot-resume',
  sql: `
ALTER TABLE runtime_bindings ADD COLUMN reboot_resume_boot_id TEXT;
CREATE INDEX idx_runtime_reboot_resume
  ON runtime_bindings(reboot_resume_boot_id) WHERE reboot_resume_boot_id IS NOT NULL;
`,
};
