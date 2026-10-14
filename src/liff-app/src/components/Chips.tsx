// 點選式選項（單選）；allowClear 時再點一次可取消（選填欄位用）
interface Props<T extends string> {
  options: readonly { value: T; label: string }[];
  value: T | undefined;
  onChange: ( v: T | undefined ) => void;
  allowClear?: boolean;
  columns?: number;
}

export default function Chips<T extends string>({ options, value, onChange, allowClear, columns }: Props<T> ) {
  return (
    <div className="chips" style={ columns ? { gridTemplateColumns: `repeat(${columns}, 1fr)` } : undefined }>
      { options.map(( o ) => {
        const selected = o.value === value;
        return (
          <button
            key={ o.value }
            type="button"
            className={ selected ? 'chip selected' : 'chip' }
            aria-pressed={ selected }
            onClick={() => onChange( selected && allowClear ? undefined : o.value )}
          >
            { o.label }
          </button>
        );
      })}
    </div>
  );
}
