// ESLint：程式風格（@stylistic）＋基本錯誤檢查（js／typescript-eslint recommended）
// 整個 repo 共用這一份（前端、Edge Functions、src 底下 HTML 的 <script>）。
//   npm run lint（在 src/liff-app 執行）會切到 repo 根目錄跑 ESLint，再回來跑 oxlint（React 相關檢查）
import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import html from 'eslint-plugin-html';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import bracketSpacing from './eslint-rules/bracket-spacing.js';

export default tseslint.config(
  { ignores: [ '**/dist/**', '**/node_modules/**' ]},
  js.configs.recommended,
  tseslint.configs.recommended,
  // HTML 裡的 <script>（W1 測試頁、ORS spike）
  {
    files: [ '**/*.html' ],
    plugins: { html },
    // <script> 內的程式比 <script> 標籤多縮 2 格，其餘照一般 2 格縮排
    settings: { 'html/indent': '+2', 'html/report-bad-indent': 'error' },
    languageOptions: { sourceType: 'script', globals: { liff: 'readonly', supabase: 'readonly' }},
  },
  // Supabase Edge Functions（Deno）
  {
    files: [ '**/supabase/functions/**/*.ts' ],
    languageOptions: { globals: { Deno: 'readonly' }},
  },
  {
    files: [ '**/*.{js,ts,tsx,html}' ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      '@stylistic': stylistic,
      local: { rules: { 'bracket-spacing': bracketSpacing }},
    },
    rules: {
      curly: [ 'error', 'all' ],
      '@stylistic/brace-style': [ 'error', '1tbs', { allowSingleLine: false }],
      '@stylistic/keyword-spacing': 'error',
      '@stylistic/indent': [ 'error', 2 ],
      '@stylistic/no-trailing-spaces': 'error',
      '@stylistic/max-statements-per-line': [ 'error', { max: 1 }],   // 一行一個敘述（補大括號後不會留下 a; b; 擠在一行）
      // ()、[]、{} 內側一律留空格：if ( x ) {、foo( x )、[ a, b ]、{ a: 1 }、m[ 1 ]、step={ 2 }
      // 例外：緊鄰另一個括號（不分種類）或空括號時不留：foo({ a })、[{ a }]、Number( m[ 1 ])、foo()、[]、{}
      // 自訂規則，見 eslint-rules/bracket-spacing.js
      'local/bracket-spacing': 'error',
      // 以下四項依現有程式碼選擇改動最少的寫法
      '@stylistic/quotes': [ 'error', 'single', { avoidEscape: true }],   // 單引號（現有 0 處要改）
      '@stylistic/jsx-quotes': [ 'error', 'prefer-double' ],               // JSX 屬性用雙引號（現有 0 處要改）
      '@stylistic/semi': [ 'error', 'always' ],                            // 加分號（現有 3 處要改）
      '@stylistic/comma-dangle': [ 'error', 'always-multiline' ],          // 多行時加尾逗號、單行不加（現有 0 處要改）
      // 每行 120 字；字串、樣板字串、註解、網址太長不算（中文說明常需要一整句）。--fix 不會自動斷行
      '@stylistic/max-len': [ 'error', {
        code: 120, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreComments: true, ignoreUrls: true,
      }],
      // 全形空白是畫面上刻意用的間隔（例：首頁「身分」那行用全形空白隔開）
      'no-irregular-whitespace': [ 'error', { skipStrings: true, skipTemplates: true, skipJSXText: true, skipComments: true }],
    },
  },
);
