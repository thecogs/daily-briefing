import { createHandler } from './handler.mjs';

const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
Deno.serve(createHandler({
  projectUrl: Deno.env.get('SUPABASE_URL'),
  serviceKey: keys['gcal'] || keys['default'] || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  owner: Deno.env.get('GCAL_OWNER_ID'),
  clientId: Deno.env.get('GCAL_CLIENT_ID'),
  clientSecret: Deno.env.get('GCAL_CLIENT_SECRET'),
  redirectUri: Deno.env.get('GCAL_REDIRECT_URI'),
  appUrl: Deno.env.get('GCAL_APP_URL'),
}));
