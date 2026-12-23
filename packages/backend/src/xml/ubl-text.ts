import { round2 } from "../utils/currency";
import { countryCode } from "../utils/tax-name";
import { amt, xmlText } from "./en16931";
import type { XmlInvoiceData } from "./types";

// Two UBL texts in which the validators read a "#" as the start of a code.
// ZUGFeRD/Factur-X has elements for both, so there the texts stay as they are.

/** The subject codes of a note (UNTDID 4451) that EN 16931 takes. */
const SUBJECT_CODES = new Set(
  `AAA AAB AAC AAD AAE AAF AAG AAI AAJ AAK AAL AAM AAN AAO AAP AAQ AAR AAS AAT AAU AAV AAW AAX AAY
AAZ ABA ABB ABC ABD ABE ABF ABG ABH ABI ABJ ABK ABL ABM ABN ABO ABP ABQ ABR ABS ABT ABU ABV ABW ABX
ABZ ACA ACB ACC ACD ACE ACF ACG ACH ACI ACJ ACK ACL ACM ACN ACO ACP ACQ ACR ACS ACT ACU ACV ACW ACX
ACY ACZ ADA ADB ADC ADD ADE ADF ADG ADH ADI ADJ ADK ADL ADM ADN ADO ADP ADQ ADR ADS ADT ADU ADV ADW
ADX ADY ADZ AEA AEB AEC AED AEE AEF AEG AEH AEI AEJ AEK AEL AEM AEN AEO AEP AEQ AER AES AET AEU AEV
AEW AEX AEY AEZ AFA AFB AFC AFD AFE AFF AFG AFH AFI AFJ AFK AFL AFM AFN AFO AFP AFQ AFR AFS AFT AFU
AFV AFW AFX AFY AFZ AGA AGB AGC AGD AGE AGF AGG AGH AGI AGJ AGK AGL AGM AGN AGO AGP AGQ AGR AGS AGT
AGU AGV AGW AGX AGY AGZ AHA AHB AHC AHD AHE AHF AHG AHH AHI AHJ AHK AHL AHM AHN AHO AHP AHQ AHR AHS
AHT AHU AHV AHW AHX AHY AHZ AIA AIB AIC AID AIE AIF AIG AIH AII AIJ AIK AIL AIM AIN AIO AIP AIQ AIR
AIS AIT AIU AIV AIW AIX AIY AIZ AJA AJB ALC ALD ALE ALF ALG ALH ALI ALJ ALK ALL ALM ALN ALO ALP ALQ
ARR ARS AUT AUU AUV AUW AUX AUY AUZ AVA AVB AVC AVD AVE AVF BAG BAH BAI BAJ BAK BAL BAM BAN BAO BAP
BAQ BAR BAS BLC BLD BLE BLF BLG BLH BLI BLJ BLK BLL BLM BLN BLO BLP BLQ BLR BLS BLT BLU BLV BLW BLX
BLY BLZ BMA BMB BMC BMD BME CCI CEX CHG CIP CLP CLR COI CUR CUS DAR DCL DEL DIN DOC DUT EUR FBC GBL
GEN GS7 HAN HAZ ICN IIN IMI IND INS INV IRP ITR ITS LAN LIN LOI MCO MDH MKS ORI OSI PAC PAI PAY PKG
PKT PMD PMT PRD PRF PRI PUR QIN QQD QUT RAH REG RET REV RQR SAF SIC SIN SLR SPA SPG SPH SPP SPT SRN
SSR SUR TCA TDT TRA TRR TXD WHI ZZZ`.split(/\s+/),
);

/** As a validator reads it: without what XML doesn't allow, every line ending as \n. */
const asRead = (text: string) => xmlText(text).replace(/\r\n?/g, "\n");

/**
 * An invoice note for UBL. Three characters between its first two "#" are read
 * as the subject code of the note (BR-CL-08), so "Order #1, #2" is refused for
 * the code "1, ". Behind a real code, AAI for general information, the note is
 * free text. One that names a code itself keeps it.
 */
export function ublNote(note: string): string {
  const [, code, rest] = asRead(note).split("#");
  if (rest === undefined || [...code].length !== 3 || SUBJECT_CODES.has(code)) return note;
  return `#AAI#${note}`;
}

/** An early payment discount as XRechnung wants it, on a line of its own. */
const SKONTO = /^#SKONTO#TAGE=\d+#PROZENT=\d+\.\d{2}(#BASISBETRAG=-?\d+\.\d{2})?#$/;

/**
 * The payment terms of an e-invoice. Between two German parties a discount in
 * percent also gets the line that software reads it from. TAGE counts from the
 * invoice date, and the percentage is one of the amount due unless a base is
 * named. There is no such line for a fixed amount or a third decimal, and none
 * next to one that the seller typed.
 */
export function paymentTerms(data: XmlInvoiceData): string | null {
  const { payment_terms: terms, early_payment: early } = data;
  const percentage = early?.percentage;
  if (
    !terms ||
    !early ||
    !percentage ||
    round2(percentage) !== percentage ||
    countryCode(data.supplier.country) !== "DE" ||
    countryCode(data.customer.country) !== "DE" ||
    asRead(terms)
      .split("\n")
      .some((line) => SKONTO.test(line.trim()))
  ) {
    return terms;
  }
  const full = amt(early.full_amount);
  const base = full === amt(data.total - (data.prepaid_amount ?? 0)) ? "" : `#BASISBETRAG=${full}`;
  return `${terms}\n#SKONTO#TAGE=${early.days}#PROZENT=${amt(percentage)}${base}#\n`;
}

/**
 * The payment terms for UBL. Between two German parties a line that starts with
 * "#" is read as an early payment discount (BR-DE-18, PEPPOL DE-R-018), so any
 * other such line gets a dash in front: "- #1: 50 % in advance". The discount
 * needs a line break behind it, and no two "#" on a line after it.
 */
export function ublPaymentTerms(terms: string): string {
  const read = asRead(terms);
  if (!/^[ \t]*#/m.test(read)) return terms;
  const lines = read.split("\n").map((line) => line.replace(/^[ \t]+(?=#)|[ \t]+$/g, ""));
  const last = lines.findLastIndex((line) => /#.+#/.test(line));
  const discounts = last >= 0 && SKONTO.test(lines[last]);
  const text = lines
    .map((line) => (line.startsWith("#") && !(discounts && SKONTO.test(line)) ? `- ${line}` : line))
    .join("\n");
  return discounts && last === lines.length - 1 ? `${text}\n` : text;
}
