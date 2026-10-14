import { createClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL } from '../config';

export const supabase = createClient( SUPABASE_URL, SUPABASE_KEY );

export type UserRole = 'customer' | 'master' | 'admin';

export interface AppUser {
  id: string;
  line_user_id: string;
  role: UserRole;
  name: string | null;
}
