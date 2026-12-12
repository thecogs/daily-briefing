import { createHandler } from './handler.mjs';

const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
Deno.serve(createHandler({
  projectUrl: Deno.env.get('SUPABASE_URL'),
  serviceKey: keys['dispatch'] || keys['default'] || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  owner: Deno.env.get('DISPATCH_OWNER_ID'),
  token: Deno.env.get('DISPATCH_WRITE_TOKEN'),
}));
