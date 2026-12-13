// Supabase Edge Function entry point. The logic lives in handler.js (tested with Node in tests/).
import { makeHandler } from './handler.js';

Deno.serve(makeHandler({ env: (k: string) => Deno.env.get(k) }));
