// 自訂規則：if、for、while、do…while、switch、catch 的括號內側要留空格
//   if ( x ) {              ✓
//   for ( const a of b ) {  ✓
//   for await ( const a of b ) {  ✓（跳過 await）
//   foo(x);                 ✓ 函式呼叫不管
// 可用 --fix 自動補空格。

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'layout',
    fixable: 'whitespace',
    docs: { description: '控制敘述（if／for／while／switch／catch）的括號內側要有空格' },
    messages: {
      afterOpen: '「(」後面要有空格',
      beforeClose: '「)」前面要有空格',
    },
    schema: [],
  },
  create( context ) {
    const sourceCode = context.sourceCode;
    const isOpen = ( t ) => t && t.type === 'Punctuator' && t.value === '(';
    const isClose = ( t ) => t && t.type === 'Punctuator' && t.value === ')';

    function check( node, open, close ) {
      if ( !isOpen( open ) || !isClose( close ) ) {
        return;
      }
      const afterOpen = sourceCode.getTokenAfter( open, { includeComments: true } );
      const beforeClose = sourceCode.getTokenBefore( close, { includeComments: true } );
      if ( afterOpen && afterOpen !== close && !sourceCode.isSpaceBetween( open, afterOpen ) ) {
        context.report( {
          node,
          loc: open.loc,
          messageId: 'afterOpen',
          fix: ( fixer ) => fixer.insertTextAfter( open, ' ' ),
        } );
      }
      if ( beforeClose && beforeClose !== open && !sourceCode.isSpaceBetween( beforeClose, close ) ) {
        context.report( {
          node,
          loc: close.loc,
          messageId: 'beforeClose',
          fix: ( fixer ) => fixer.insertTextBefore( close, ' ' ),
        } );
      }
    }

    // 關鍵字（for await 再跳過 await）之後的第一個「(」，與本體前面的「)」
    function keywordParens( node, body ) {
      let open = sourceCode.getFirstToken( node, 1 );
      if ( open && open.value === 'await' ) {
        open = sourceCode.getTokenAfter( open );
      }
      check( node, open, sourceCode.getTokenBefore( body ) );
    }

    return {
      IfStatement( node ) {
        keywordParens( node, node.consequent );
      },
      WhileStatement( node ) {
        keywordParens( node, node.body );
      },
      ForStatement( node ) {
        keywordParens( node, node.body );
      },
      ForInStatement( node ) {
        keywordParens( node, node.body );
      },
      ForOfStatement( node ) {
        keywordParens( node, node.body );
      },
      SwitchStatement( node ) {
        const brace = sourceCode.getTokenAfter( node.discriminant, ( t ) => t.value === '{' );
        keywordParens( node, brace );
      },
      DoWhileStatement( node ) {
        const whileKw = sourceCode.getTokenAfter( node.body, ( t ) => t.value === 'while' );
        const open = sourceCode.getTokenAfter( whileKw );
        let close = sourceCode.getLastToken( node );
        if ( close.value === ';' ) {
          close = sourceCode.getTokenBefore( close );
        }
        check( node, open, close );
      },
      CatchClause( node ) {
        if ( !node.param ) {
          return; // catch { … } 沒有括號
        }
        check( node, sourceCode.getFirstToken( node, 1 ), sourceCode.getTokenBefore( node.body ) );
      },
    };
  },
};
