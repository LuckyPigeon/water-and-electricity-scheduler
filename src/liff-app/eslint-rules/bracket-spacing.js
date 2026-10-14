// 自訂規則：()、[]、{} 三種括號用同一套規則判斷內側空格（可用 --fix 自動修）
//   - 左括號後面接文字、或右括號前面是文字：要空格     foo( x )、[ a, b ]、{ a: 1 }、m[ 1 ]
//   - 兩個括號緊鄰（不分種類）：不留空格               foo({ a })、[{ a }]、Number( m[ 1 ])、f( 1 )}
//   - 空括號：不留空格                                 foo()、[]、{}
//   - 括號後面（或前面）直接換行：不檢查
// 為什麼不用內建的 space-in-parens＋array-bracket-spacing＋object-curly-spacing：
//   三條各自只看自己那種括號，不同種類緊鄰時判斷不一致（例：[ foo( a ) ] 的「) ]」會被要求留空格）
// JSX 的 {} 也適用：<Step step={ 2 } />、{ error && <p>…</p> }

const OPEN = new Set([ '(', '[', '{' ]);
const CLOSE = new Set([ ')', ']', '}' ]);

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'layout',
    fixable: 'whitespace',
    docs: { description: '()、[]、{} 內側留空格；緊鄰的括號與空括號不留' },
    messages: {
      needAfter: '「{{v}}」後面要有空格',
      needBefore: '「{{v}}」前面要有空格',
      noAfter: '「{{v}}」後面不要空格',
      noBefore: '「{{v}}」前面不要空格',
    },
    schema: [],
  },
  create( context ) {
    const sourceCode = context.sourceCode;
    const isBracket = ( t, set ) => t && t.type === 'Punctuator' && set.has( t.value );
    const sameLine = ( a, b ) => a.loc.end.line === b.loc.start.line;

    function check( left, right, node, wantSpace, messageId, at ) {
      const hasSpace = sourceCode.isSpaceBetween( left, right );
      if ( hasSpace === wantSpace ) {
        return;
      }
      context.report({
        node,
        loc: at.loc,
        messageId,
        data: { v: at.value },
        fix: ( fixer ) => wantSpace
          ? fixer.insertTextAfter( left, ' ' )
          : fixer.removeRange([ left.range[ 1 ], right.range[ 0 ]]),
      });
    }

    return {
      'Program:exit'( node ) {
        for ( const t of sourceCode.ast.tokens ) {
          if ( isBracket( t, OPEN )) {
            const next = sourceCode.getTokenAfter( t, { includeComments: true });
            if ( !next || !sameLine( t, next )) {
              continue;
            }
            // 接著是任何括號（含自己的右括號＝空括號）就不留空格，否則要空格
            const want = !( isBracket( next, OPEN ) || isBracket( next, CLOSE ));
            check( t, next, node, want, want ? 'needAfter' : 'noAfter', t );
          } else if ( isBracket( t, CLOSE )) {
            const prev = sourceCode.getTokenBefore( t, { includeComments: true });
            if ( !prev || !sameLine( prev, t ) || isBracket( prev, OPEN )) {
              continue; // 空括號已由左括號那邊判斷
            }
            const want = !isBracket( prev, CLOSE );
            check( prev, t, node, want, want ? 'needBefore' : 'noBefore', t );
          }
        }
      },
    };
  },
};
