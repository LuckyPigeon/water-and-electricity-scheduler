import { shortTime, slotText } from '../../lib/format';

export interface UnableEvent {
  id: number;
  source: 'master' | 'unschedulable';
  reason: string;
  deadline: string;
  choice: 'withdraw' | 'rematch' | 'expired' | 'reauth_failed' | null;
  new_slot_start: string | null;
  new_slot_end: string | null;
}

const CHOICE_LABEL = {
  withdraw: '已撤單',
  rematch: '繼續媒合',
  expired: '逾時自動撤單',
  reauth_failed: '授權失敗',
};

export default function UnableChoiceStatus({ event }: { event: UnableEvent }) {
  return (
    <span>
      { event.choice ? CHOICE_LABEL[ event.choice ] : '等待選擇' }
      { !event.choice && <>（期限 <strong>{ shortTime( event.deadline )}</strong>）</> }
      { event.choice === 'rematch' && event.new_slot_start && event.new_slot_end &&
        <>（新時段 <strong>{ slotText( event.new_slot_start, event.new_slot_end )}</strong>）</> }
    </span>
  );
}
