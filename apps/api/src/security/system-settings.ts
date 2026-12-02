import { db } from '../db.js';
import { z } from 'zod';
const allowedNumber = (values: readonly number[]) => z.number().int().refine(value => values.includes(value), 'Unsupported setting value');
export const editableSettings = z.object({
 companyName: z.string().trim().min(1).max(120).refine(v=>!/[\u0000-\u001f\u007f]/.test(v)),
 defaultCurrency: z.enum(['GEL','USD','EUR']),
 defaultCondition: z.enum(['Excellent','Good','Fair','Damaged','Poor']),
 licenseReminderDays: allowedNumber([7,14,30]),
 maintenanceReminderDays: allowedNumber([3,7,14,30]),
 sessionHours: allowedNumber([4,8,12,24]),
 passwordMinimum: allowedNumber([6,8,10,12,16]),
 resourceDocumentMiB: allowedNumber([1,2])
}).strict();
export async function readSettings(){
 return db.systemSettings.findUniqueOrThrow({where:{id:'global'}});
}
export const settingKeys = Object.keys(editableSettings.shape) as (keyof z.infer<typeof editableSettings>)[];
