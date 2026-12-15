// Whitelist only unambiguous equivalent measurement labels. Never convert values.
const aliases:Record<string,string>={pcs:'pcs',piece:'pcs',pieces:'pcs',m:'m',meter:'m',meters:'m',metre:'m',metres:'m',roll:'roll',rolls:'roll',pack:'pack',packs:'pack',box:'box',boxes:'box',set:'set',sets:'set',kg:'kg',kilogram:'kg',kilograms:'kg',l:'l',liter:'l',liters:'l',litre:'l',litres:'l'};
function normalize(value:string){const key=value.normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase();return Object.hasOwn(aliases,key)?aliases[key]:key;}
export const equivalentInventoryUnit=(before:string,after:string)=>normalize(before)===normalize(after);
