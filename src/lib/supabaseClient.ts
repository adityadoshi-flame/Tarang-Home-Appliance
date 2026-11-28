import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { validatePublicSupabaseKey, validateSupabaseUrl } from './phase1Check';

export interface SupabaseRuntimeConfig {
  configured: boolean;
  url: string;
  anonKey: string;
  keyType?: string;
  error?: string;
}

let cachedConfig: SupabaseRuntimeConfig | null = null;
let cachedStandardClient: SupabaseClient | null = null;
let cachedEvalClient: SupabaseClient | null = null;

export async function loadSupabaseConfig(): Promise<SupabaseRuntimeConfig> {
  if (cachedConfig) return cachedConfig;

  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '';
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '';

  if (envUrl && envKey) {
    const keyCheck = validatePublicSupabaseKey(envKey);
    if (!validateSupabaseUrl(envUrl)) {
      cachedConfig = {
        configured: false,
        url: '',
        anonKey: '',
        error: 'VITE_SUPABASE_URL is not a valid HTTPS URL.',
      };
      return cachedConfig;
    }
    if (!keyCheck.valid) {
      cachedConfig = {
        configured: false,
        url: '',
        anonKey: '',
        error: keyCheck.reason,
      };
      return cachedConfig;
    }
    cachedConfig = {
      configured: true,
      url: envUrl.trim(),
      anonKey: envKey.trim(),
      keyType: keyCheck.keyType,
    };
    return cachedConfig;
  }

  try {
    const res = await fetch('/api/supabase-config');
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as SupabaseRuntimeConfig;
    cachedConfig = data;
    return data;
  } catch (err) {
    cachedConfig = {
      configured: false,
      url: '',
      anonKey: '',
      error: err instanceof Error ? err.message : 'Unable to load Supabase configuration.',
    };
    return cachedConfig;
  }
}

export function resetSupabaseConfigCache(): void {
  cachedConfig = null;
  cachedStandardClient = null;
  cachedEvalClient = null;
}

export async function getSupabaseClient(): Promise<SupabaseClient> {
  if (cachedStandardClient) return cachedStandardClient;
  const cfg = await loadSupabaseConfig();
  if (!cfg.configured) {
    throw new Error(cfg.error ?? 'Supabase is not configured.');
  }
  cachedStandardClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'tarang-standard',
    },
  });
  return cachedStandardClient;
}

export async function getEvalSupabaseClient(): Promise<SupabaseClient> {
  if (cachedEvalClient) return cachedEvalClient;
  const cfg = await loadSupabaseConfig();
  if (!cfg.configured) {
    throw new Error(cfg.error ?? 'Supabase is not configured.');
  }
  cachedEvalClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: 'tarang-eval',
    },
    global: {
      headers: {
        'x-tarang-screen': 'evaluation',
      },
    },
  });
  return cachedEvalClient;
}
