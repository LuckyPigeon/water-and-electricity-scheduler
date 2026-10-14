// ESLint：程式風格（@stylistic）＋基本錯誤檢查（js／typescript-eslint recommended）
// React 相關檢查仍交給 oxlint（npm run lint 會兩個都跑）
import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: [ 'dist', 'node_modules' ] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: [ '**/*.{js,ts,tsx}' ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      '@stylistic': stylistic,
    },
    rules: {
      curly: [ 'error', 'all' ],
      '@stylistic/brace-style': [ 'error', '1tbs', { allowSingleLine: false } ],
      '@stylistic/keyword-spacing': 'error',
      '@stylistic/indent': [ 'error', 2 ],
      '@stylistic/no-trailing-spaces': 'error',
      // 括號內側一律留空格：if ( x ) {、foo( x )、( a ) => …
      // 例外：緊鄰另一個括號時不加，例如 foo(() => …)、foo({ a })、foo([ 1 ])、)})；空括號 foo() 不加
      '@stylistic/space-in-parens': [ 'error', 'always', { exceptions: [ '{}', '[]', '()', 'empty' ] } ],
      // 以下四項依現有程式碼選擇改動最少的寫法
      '@stylistic/quotes': [ 'error', 'single', { avoidEscape: true } ],   // 單引號（現有 0 處要改）
      '@stylistic/jsx-quotes': [ 'error', 'prefer-double' ],               // JSX 屬性用雙引號（現有 0 處要改）
      '@stylistic/semi': [ 'error', 'always' ],                            // 加分號（現有 3 處要改）
      '@stylistic/comma-dangle': [ 'error', 'always-multiline' ],          // 多行時加尾逗號、單行不加（現有 0 處要改）
      // 每行 120 字；字串、樣板字串、註解、網址太長不算（中文說明常需要一整句）。--fix 不會自動斷行
      '@stylistic/max-len': [ 'error', {
        code: 120, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreComments: true, ignoreUrls: true,
      } ],
      // 全形空白是畫面上刻意用的間隔（例：「身分：案主　·　看得到 3 筆訂單」）
      'no-irregular-whitespace': [ 'error', { skipStrings: true, skipTemplates: true, skipJSXText: true, skipComments: true } ],
    },
  },
);
