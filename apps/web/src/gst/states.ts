/** GST state / UT codes as used in GSTIN and "place of supply" ("27-Maharashtra"). */
export const STATE_NAMES: Readonly<Record<string, string>> = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh',
  '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep',
  '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
}

/** '27' -> '27-Maharashtra'; an unknown code is shown as is. */
export function placeOfSupply(code: string | null): string {
  if (!code) return ''
  const name = STATE_NAMES[code]
  return name ? `${code}-${name}` : code
}

/** State code from a GSTIN (its first two digits), or null when it does not look like one. */
export function stateOfGstin(gstin: string | null | undefined): string | null {
  const m = /^(\d{2})[0-9A-Z]{13}$/.exec((gstin ?? '').trim().toUpperCase())
  return m && STATE_NAMES[m[1]] ? m[1] : null
}

/** Unit quantity codes of the GST return forms for our units. */
export const UQC: Readonly<Record<string, string>> = {
  piece: 'PCS', packet: 'PAC', strip: 'STR', bottle: 'BTL', dozen: 'DOZ', kg: 'KGS', g: 'GMS', litre: 'LTR', ml: 'MLT',
  bag: 'BAG', box: 'BOX', case: 'CAS', carton: 'CTN', bundle: 'BDL', quintal: 'QTL',
}
export const uqcOf = (unit: string | null | undefined): string => UQC[unit ?? ''] ?? 'OTH'
