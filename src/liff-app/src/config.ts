// 這三個值都可以公開（publishable key 本來就會出現在前端）。
// 絕對不能放 Secret key / service_role key。
function required( name: string, value: string | undefined ): string {
  if ( !value ) {
    throw new Error( `缺少環境變數 ${name}（請看 liff-app/README.md）` );
  }
  return value;
}

export const LIFF_ID = required( 'VITE_LIFF_ID', import.meta.env.VITE_LIFF_ID );
export const SUPABASE_URL = required( 'VITE_SUPABASE_URL', import.meta.env.VITE_SUPABASE_URL );
export const SUPABASE_KEY = required(
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);
