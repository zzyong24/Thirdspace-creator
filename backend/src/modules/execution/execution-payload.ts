import { sql } from "drizzle-orm";
import { executionTasks } from "../../schema/intelligence";

// 只能在行锁内、原任务已按对象校验后用于局部更新。旧列可能把对象保存为
// 一层 JSON 字符串。列解码器会解开它，但 jsonb_set 直接作用于数据库原值。
export function validatedPayloadForUpdate() {
  const value = executionTasks.payload;
  return sql`case when jsonb_typeof(${value}) = 'string'
    then (${value} #>> '{}')::jsonb else ${value} end`;
}
