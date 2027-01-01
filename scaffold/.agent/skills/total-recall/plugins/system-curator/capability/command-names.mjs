// Pure compatibility rules for commands in older saved instructions.
export const PRESENT_CMD_RE = /(?:^|[\s`('"[])(?:present|total-recall|ssss)\s+([a-z][a-z0-9-]{1,36})(?=$|[\s`.,;:)'"\]])/g;

export function normalizeLegacyNaming(text = '') {
  return String(text || '')
    .replace(/\bnpx\s+total-recall\b/g, 'present')
    .replace(/\btotal-recall\s+tr-preflight\s+--ack\b/g, 'present preflight ack')
    .replace(/\bTotal\s+Recall\s+CLI\b/g, 'Present CLI')
    .replace(/\bvibebrain-remote\b/g, 'present-home');
}

export function normalizeCommandId(id) {
  return id.toLowerCase().replace(/^(?:npx\s+)?total-recall\s+/, 'present ');
}
