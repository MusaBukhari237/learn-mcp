import type {z} from 'zod'
import type {billingOutput} from './contracts'
export function Plan({plan,used,limit}:z.infer<typeof billingOutput>){
 return <section className="plan"><span>Stockroom · Monthly usage</span><h2>{plan}</h2><strong>{used.toLocaleString()} / {limit.toLocaleString()} calls</strong><progress aria-label="Monthly allowance" value={Math.min(used,limit)} max={limit}/><p>{Math.max(limit-used,0)} remaining · resets on the first day of the month, UTC</p></section>
}
