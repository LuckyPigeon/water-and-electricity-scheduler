// ⓘ 說明：點一下打開，再點一下或點旁邊關閉（時段備註的說明，M-03、M-06）
import { useEffect, useRef, useState, type ReactNode } from 'react';

export default function InfoTip({ label = '說明', children }: { label?: string; children: ReactNode }) {
  const [ open, setOpen ] = useState( false );
  const ref = useRef<HTMLSpanElement>( null );

  useEffect(() => {
    if ( !open ) {
      return;
    }
    const close = ( e: Event ) => {
      if ( ref.current && !ref.current.contains( e.target as Node )) {
        setOpen( false );
      }
    };
    document.addEventListener( 'pointerdown', close );
    return () => document.removeEventListener( 'pointerdown', close );
  }, [ open ]);

  return (
    <span ref={ ref } className="info-tip">
      <button type="button" className="info-tip-btn" aria-label={ label } aria-expanded={ open }
        onClick={() => setOpen(( o ) => !o )}>
        ⓘ
      </button>
      { open && <span className="info-tip-pop small" role="note">{ children }</span> }
    </span>
  );
}
