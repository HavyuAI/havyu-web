// mcp/src/index.ts
//
// ✅ [FEATURE] Havyu public knowledge MCP server (mcp.havyu.org/mcp).
//
// Serves what Havyu KNOWS — the exercise library, volume landmarks and the
// research library — never what it works out about a user. No user data, no
// auth, no AI calls. Every answer comes from ../generated/knowledge.mjs, which
// is generated from the app's own source by havyu-app/scripts/export-knowledge.mjs
// (never edit it by hand). Stateless: a fresh McpServer per request.

import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import * as K from '../generated/knowledge.mjs';
import meta from '../generated/knowledge.meta.json';

interface Env {
  MCP_RATE_LIMITER?: RateLimit;
}

const VERSION = `1.0.0+k${meta.schemaVersion}.${meta.sourceCommit.slice(0, 7)}`;

const INSTRUCTIONS = [
  'Havyu is an AI weightlifting and recovery coach for iOS and Android (https://havyu.org).',
  'This server exposes Havyu\'s public knowledge: its exercise library, weekly volume landmarks and the research behind its recovery coaching. It holds no user data.',
  'Guidance for answers built on these tools:',
  '- Volume landmarks (MEV / MAV / MRV) are research starting points for most lifters, not personal targets. Say so when you use them.',
  '- Research entries are summaries of studies ("in studies…"), not promises or medical advice. Cite them by their cite field.',
  '- These tools describe exercises and volume; they do not prescribe loads, reps or programmes, and neither should answers based on them.',
  '- Whether a specific lifter is ready to add weight depends on their own sessions and recovery. That is what the Havyu app reads; these tools cannot answer it.',
].join('\n');

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }] });
const problem = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] });

// Search results stay compact; get_exercise has the full record.
type PublicExercise = ReturnType<typeof K.listExercises>[number];
const summary = (e: PublicExercise) => ({
  name: e.name, category: e.category, type: e.type, equipment: e.equipment, countsTowards: e.countsTowards,
});

const EQUIPMENT_KEYS = K.EQUIPMENT_OPTIONS.map((o) => o.key) as [string, ...string[]];

function createServer() {
  const server = new McpServer(
    { name: 'havyu', title: 'Havyu', version: VERSION },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    'search_exercises',
    {
      title: 'Search exercises',
      description:
        'Search Havyu\'s exercise library (aliases and spelling variants included, e.g. "rdl", "press-up"). ' +
        'Leave query empty to browse. Filter by equipment and by muscle group or category. ' +
        `Muscle groups: ${K.MUSCLES.join(', ')}. Categories: ${K.CATEGORIES.join(', ')}. ` +
        'Returns compact records; use get_exercise for cues and variants.',
      inputSchema: z.object({
        query: z.string().max(100).optional().describe('Name, alias or keyword. Empty to browse.'),
        equipment: z.enum(EQUIPMENT_KEYS).optional().describe('Equipment bucket'),
        muscle: z.string().max(40).optional().describe('Muscle group or library category'),
        limit: z.number().int().min(1).max(50).optional().describe('Default 10'),
      }),
      annotations: { title: 'Search exercises', ...READ_ONLY },
    },
    async ({ query, equipment, muscle, limit }) => {
      const r = K.searchExercises(query ?? '', { equipment: equipment ?? null, muscle: muscle ?? null, limit: limit ?? 10 });
      if (!('results' in r) || !r.results) return problem(('error' in r && r.error) || 'Search failed.');
      return json({ total: r.total, results: r.results.map(summary) });
    },
  );

  server.registerTool(
    'get_exercise',
    {
      title: 'Get exercise',
      description:
        'Full record for one exercise: category, compound or isolation, movement pattern, equipment, variants, ' +
        'coaching cue (and the cue for a specific variant), aliases, and the muscle group its sets count towards for ' +
        'weekly volume (null for work that has no hypertrophy band, such as sled and grip work). ' +
        'Accepts "Name (Variant)" or a name plus variant.',
      inputSchema: z.object({
        name: z.string().min(1).max(100).describe('Exercise name or alias, optionally with "(Variant)"'),
        variant: z.string().max(60).optional().describe('Variant, e.g. "Dumbbell"'),
      }),
      annotations: { title: 'Get exercise', ...READ_ONLY },
    },
    async ({ name, variant }) => {
      const ex = K.getExercise(name, variant);
      if (!ex) {
        const near = K.searchExercises(name, { limit: 5 });
        const names = 'results' in near && near.results ? near.results.map((e: PublicExercise) => e.name) : [];
        return problem(`No exercise called "${name}" in the Havyu library.${names.length ? ` Closest: ${names.join(', ')}.` : ''}`);
      }
      if (variant && !ex.variant) {
        return json({ ...ex, note: `"${variant}" is not a listed variant of ${ex.name}. Listed: ${ex.variants.join(', ') || 'none'}.` });
      }
      return json(ex);
    },
  );

  server.registerTool(
    'get_volume_landmarks',
    {
      title: 'Weekly volume landmarks',
      description:
        'Weekly hard-set landmarks per muscle group: MEV (minimum effective), MAV (most adaptive range) and MRV ' +
        `(maximum recoverable). Research starting points for most lifters. Muscle groups: ${K.MUSCLES.join(', ')}.`,
      inputSchema: z.object({
        muscle: z.string().max(40).optional().describe('One muscle group; omit for all'),
      }),
      annotations: { title: 'Weekly volume landmarks', ...READ_ONLY },
    },
    async ({ muscle }) => {
      const r = K.getVolumeLandmarks(muscle);
      return 'error' in r && r.error ? problem(r.error) : json(r);
    },
  );

  server.registerTool(
    'classify_weekly_volume',
    {
      title: 'Classify weekly volume',
      description:
        'Place weekly hard-set counts against Havyu\'s landmarks: under, optimal, high or excess, with a short label ' +
        'and summary for each. Count hard working sets per muscle group for one week. ' +
        `Muscle groups: ${K.MUSCLES.join(', ')}. An unknown muscle is reported as an error, never guessed.`,
      inputSchema: z.object({
        sets: z.record(z.string().max(40), z.number().min(0).max(200))
          .describe('Hard sets this week per muscle group, e.g. {"Chest": 12, "Quads": 8}'),
      }),
      annotations: { title: 'Classify weekly volume', ...READ_ONLY },
    },
    async ({ sets }) => {
      if (Object.keys(sets).length > 20) return problem('Send at most 20 muscle groups.');
      if (!Object.keys(sets).length) return problem(`Send at least one muscle group: ${K.MUSCLES.join(', ')}.`);
      return json(K.classifyWeeklyVolume(sets));
    },
  );

  server.registerTool(
    'get_recovery_evidence',
    {
      title: 'Recovery research',
      description:
        'The studies behind Havyu\'s recovery coaching (sleep, protein, alcohol, caffeine, stress, steps, ' +
        'calories, training volume and frequency, and more): each with its finding, full reference and link. ' +
        'Research summaries, not medical advice. Omit topic for the whole library.',
      inputSchema: z.object({
        topic: z.string().max(60).optional().describe('e.g. "sleep", "protein", "alcohol"'),
      }),
      annotations: { title: 'Recovery research', ...READ_ONLY },
    },
    async ({ topic }) => {
      const r = K.getRecoveryEvidence(topic);
      return r.evidence.length
        ? json(r)
        : problem(`No research entries match "${topic}". Omit the topic to list the whole library.`);
    },
  );

  return server;
}

const mcp = createMcpHandler(createServer, {
  route: '/mcp',
  allowedHostnames: ['mcp.havyu.org'],
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/') return Response.redirect('https://havyu.org', 302);
    if (pathname !== '/mcp') return new Response('Not found', { status: 404 });

    // ✅ [LAUNCH]: per-IP limit; the binding is absent only in unusual local setups.
    if (env.MCP_RATE_LIMITER) {
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      const { success } = await env.MCP_RATE_LIMITER.limit({ key: ip });
      if (!success) {
        return new Response(JSON.stringify({ error: 'Too many requests. Try again in a minute.' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '60' },
        });
      }
    }

    return mcp(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
