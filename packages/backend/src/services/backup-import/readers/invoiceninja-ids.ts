// Invoice Ninja's numbers for currencies, countries and payment types. A backup
// names them by number only.

/** By their number, the first is 1. */
const CURRENCIES = [
  "USD GBP EUR ZAR DKK ILS SEK KES CAD PHP INR AUD SGD NOK NZD VND CHF GTQ MYR BRL THB NGN",
  "ARS BDT AED HKD IDR MXN EGP COP XOF CNY RWF TZS ANG TTD XCD GHS BGN AWG TRY RON HRK SAR",
  "JPY MVR CRC PKR PLN LKR CZK UYU NAD TND RUB MZN OMR UAH MOP TWD DOP CLP ISK PGK JOD MMK",
  "PEN BWP HUF UGX BBD BND GEL QAR HNL SRD BHD VES KRW MAD JMD AOA HTG ZMW NPR XPF MUR CVE",
  "KWD DZD MKD FJD BOB ALL RSD LBP AMD AZN BAM BYN GIP MDL KZT ETB GMD PYG MWK ZWL KHR VUV",
  "CUP KYD SZL BZD LYD XAG XAU NIO MGA TOP LAK BTN MRU BMD XAF CDF DJF ERN FKP GNF IQD LSL",
  "MNT SCR SBD SOS SSP SDG TJS TMT UZS WST XCG SYP",
]
  .join(" ")
  .split(" ");

/** ISO 3166-1: the two letters, then the number. */
const COUNTRIES = [
  "AD20 AE784 AF4 AG28 AI660 AL8 AM51 AO24 AQ10 AR32 AS16 AT40 AU36 AW533 AX248 AZ31 BA70",
  "BB52 BD50 BE56 BF854 BG100 BH48 BI108 BJ204 BL652 BM60 BN96 BO68 BQ535 BR76 BS44 BT64 BV74",
  "BW72 BY112 BZ84 CA124 CC166 CD180 CF140 CG178 CH756 CI384 CK184 CL152 CM120 CN156 CO170",
  "CR188 CU192 CV132 CW531 CX162 CY196 CZ203 DE276 DJ262 DK208 DM212 DO214 DZ12 EC218 EE233",
  "EG818 EH732 ER232 ES724 ET231 FI246 FJ242 FK238 FM583 FO234 FR250 GA266 GB826 GD308 GE268",
  "GF254 GG831 GH288 GI292 GL304 GM270 GN324 GP312 GQ226 GR300 GS239 GT320 GU316 GW624 GY328",
  "HK344 HM334 HN340 HR191 HT332 HU348 ID360 IE372 IL376 IM833 IN356 IO86 IQ368 IR364 IS352",
  "IT380 JE832 JM388 JO400 JP392 KE404 KG417 KH116 KI296 KM174 KN659 KP408 KR410 KW414 KY136",
  "KZ398 LA418 LB422 LC662 LI438 LK144 LR430 LS426 LT440 LU442 LV428 LY434 MA504 MC492 MD498",
  "ME499 MF663 MG450 MH584 MK807 ML466 MM104 MN496 MO446 MP580 MQ474 MR478 MS500 MT470 MU480",
  "MV462 MW454 MX484 MY458 MZ508 NA516 NC540 NE562 NF574 NG566 NI558 NL528 NO578 NP524 NR520",
  "NU570 NZ554 OM512 PA591 PE604 PF258 PG598 PH608 PK586 PL616 PM666 PN612 PR630 PS275 PT620",
  "PW585 PY600 QA634 RE638 RO642 RS688 RU643 RW646 SA682 SB90 SC690 SD729 SE752 SG702 SH654",
  "SI705 SJ744 SK703 SL694 SM674 SN686 SO706 SR740 SS728 ST678 SV222 SX534 SY760 SZ748 TC796",
  "TD148 TF260 TG768 TH764 TJ762 TK772 TL626 TM795 TN788 TO776 TR792 TT780 TV798 TW158 TZ834",
  "UA804 UG800 UM581 US840 UY858 UZ860 VA336 VC670 VE862 VG92 VI850 VN704 VU548 WF876 WS882",
  "YE887 YT175 ZA710 ZM894 ZW716",
]
  .join(" ")
  .split(" ");

export function ninjaCurrency(id: number): string | null {
  return CURRENCIES[id - 1] ?? null;
}

const countryCodes = new Map(COUNTRIES.map((c) => [Number(c.slice(2)), c.slice(0, 2)]));

export function ninjaCountry(id: number): string | null {
  return countryCodes.get(id) ?? null;
}

const CARDS = new Set([3, 5, 6, 7, 8, 9, 10, 11, 12, 16, 17, 18, 19, 20, 21, 22]);
const BANK = new Set([1, 4, 29, 30, 34, 42, 43, 44, 45, 49, 50]);
const OTHERS: Record<number, string> = {
  13: "PayPal",
  14: "Google Wallet",
  23: "iZettle",
  24: "Swish",
  25: "Venmo",
  26: "Money Order",
  27: "Alipay",
  28: "Sofort",
  31: "Cryptocurrency",
  33: "Zelle",
  35: "KBC/CBC",
  36: "Bancontact",
  37: "iDEAL",
  38: "Hosted Page",
  39: "GiroPay",
  40: "Przelewy24",
  41: "EPS",
  46: "FPX",
  47: "Klarna",
  48: "Interac e-Transfer",
  51: "Cash App",
  52: "Pay Later",
  53: "Mobile Payment",
  54: "PromptPay",
};

/** The method a payment type stands for, and its name when that says more than the method. */
export function ninjaPaymentType(id: number): { method: string | null; name: string | null } {
  if (id === 2) return { method: "Cash", name: null };
  if (id === 15) return { method: "Check", name: null };
  if (id === 32) return { method: "Credit", name: null };
  if (CARDS.has(id)) return { method: "Card", name: null };
  if (BANK.has(id)) return { method: "Bank transfer", name: null };
  return id ? { method: "Other", name: OTHERS[id] ?? null } : { method: null, name: null };
}
