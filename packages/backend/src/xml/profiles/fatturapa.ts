import type { XmlProfile } from "../base-profile";
import { decimal, esc, lineTexts, quantityAndPrice } from "../en16931";
import {
  addressText,
  cityText,
  descriptionText,
  fileNumber,
  fiscalId,
  nameText,
  numberText,
  reasonTexts,
} from "../fatturapa-text";
import type { XmlInvoiceData } from "../types";

/** The most decimals of a quantity and a unit price (QuantitaType, Amount8DecimalType). */
const LIMITS = { quantity: 8, price: 8 };

function amt(n: number): string {
  return n.toFixed(2);
}

export class FatturaPaProfile implements XmlProfile {
  getProfileId(): string {
    return "fatturapa";
  }
  getProfileName(): string {
    return "FatturaPA (Italian e-invoicing)";
  }
  getMimeType(): string {
    return "application/xml";
  }

  generateXml(data: XmlInvoiceData): string {
    const isCredit = data.type === "credit_note";
    const tipoDoc = isCredit ? "TD04" : "TD01";
    const sellerCountry = data.supplier.country || "IT";
    const buyerCountry = data.customer.country || "IT";
    const { tax_id, tax_number } = data.supplier;
    const vatId = fiscalId(tax_id, sellerCountry);
    const sellerId = vatId.code ? vatId : fiscalId(tax_number, sellerCountry);
    const buyerId = fiscalId(data.customer.tax_id, buyerCountry);
    // The whole address in one text is for a business that has only that.
    const seller = addressText(
      data.supplier.street || data.supplier.address,
      data.supplier.postal_code,
    );
    const buyer = addressText(data.customer.address_line1, data.customer.postal_code);

    const lines: string[] = [];
    lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    lines.push(
      `<p:FatturaElettronica versione="FPR12" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`,
    );

    // Header
    lines.push(`  <FatturaElettronicaHeader>`);

    // DatiTrasmissione
    lines.push(`    <DatiTrasmissione>`);
    lines.push(`      <IdTrasmittente>`);
    lines.push(`        <IdPaese>${esc(sellerId.country)}</IdPaese>`);
    lines.push(`        <IdCodice>${esc(sellerId.code || "00000000000")}</IdCodice>`);
    lines.push(`      </IdTrasmittente>`);
    lines.push(`      <ProgressivoInvio>${fileNumber(data.invoice_number)}</ProgressivoInvio>`);
    lines.push(`      <FormatoTrasmissione>FPR12</FormatoTrasmissione>`);
    lines.push(`      <CodiceDestinatario>0000000</CodiceDestinatario>`);
    lines.push(`    </DatiTrasmissione>`);

    // CedentePrestatore (Supplier)
    lines.push(`    <CedentePrestatore>`);
    lines.push(`      <DatiAnagrafici>`);
    lines.push(`        <IdFiscaleIVA>`);
    lines.push(`          <IdPaese>${esc(sellerId.country)}</IdPaese>`);
    lines.push(`          <IdCodice>${esc(sellerId.code)}</IdCodice>`);
    lines.push(`        </IdFiscaleIVA>`);
    lines.push(
      `        <Anagrafica><Denominazione>${esc(nameText(data.supplier.name))}</Denominazione></Anagrafica>`,
    );
    lines.push(`        <RegimeFiscale>RF01</RegimeFiscale>`);
    lines.push(`      </DatiAnagrafici>`);
    lines.push(`      <Sede>`);
    lines.push(`        <Indirizzo>${esc(seller.address)}</Indirizzo>`);
    lines.push(`        <CAP>${seller.cap}</CAP>`);
    lines.push(`        <Comune>${esc(cityText(data.supplier.city))}</Comune>`);
    lines.push(`        <Nazione>${esc(sellerCountry)}</Nazione>`);
    lines.push(`      </Sede>`);
    lines.push(`    </CedentePrestatore>`);

    // CessionarioCommittente (Customer)
    lines.push(`    <CessionarioCommittente>`);
    lines.push(`      <DatiAnagrafici>`);
    if (buyerId.code) {
      lines.push(`        <IdFiscaleIVA>`);
      lines.push(`          <IdPaese>${esc(buyerId.country)}</IdPaese>`);
      lines.push(`          <IdCodice>${esc(buyerId.code)}</IdCodice>`);
      lines.push(`        </IdFiscaleIVA>`);
    }
    lines.push(
      `        <Anagrafica><Denominazione>${esc(nameText(data.customer.name))}</Denominazione></Anagrafica>`,
    );
    lines.push(`      </DatiAnagrafici>`);
    lines.push(`      <Sede>`);
    lines.push(`        <Indirizzo>${esc(buyer.address)}</Indirizzo>`);
    lines.push(`        <CAP>${buyer.cap}</CAP>`);
    lines.push(`        <Comune>${esc(cityText(data.customer.city))}</Comune>`);
    lines.push(`        <Nazione>${esc(buyerCountry)}</Nazione>`);
    lines.push(`      </Sede>`);
    lines.push(`    </CessionarioCommittente>`);
    lines.push(`  </FatturaElettronicaHeader>`);

    // Body
    lines.push(`  <FatturaElettronicaBody>`);

    // DatiGenerali
    lines.push(`    <DatiGenerali>`);
    lines.push(`      <DatiGeneraliDocumento>`);
    lines.push(`        <TipoDocumento>${tipoDoc}</TipoDocumento>`);
    lines.push(`        <Divisa>${esc(data.currency)}</Divisa>`);
    lines.push(`        <Data>${data.issue_date}</Data>`);
    lines.push(`        <Numero>${esc(numberText(data.invoice_number))}</Numero>`);
    // Negative on a credit note, like the lines and the total.
    if (data.discount_amount !== 0) {
      lines.push(`        <ScontoMaggiorazione>`);
      lines.push(`          <Tipo>SC</Tipo>`);
      lines.push(`          <Importo>${amt(data.discount_amount)}</Importo>`);
      lines.push(`        </ScontoMaggiorazione>`);
    }
    lines.push(`        <ImportoTotaleDocumento>${amt(data.total)}</ImportoTotaleDocumento>`);
    const texts = lineTexts(data);
    for (const text of texts.document.flatMap(reasonTexts)) {
      lines.push(`        <Causale>${esc(text)}</Causale>`);
    }
    lines.push(`      </DatiGeneraliDocumento>`);
    lines.push(`    </DatiGenerali>`);

    // DatiBeniServizi
    lines.push(`    <DatiBeniServizi>`);
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      const { quantity, price } = quantityAndPrice(item, data.prices_include_tax, LIMITS);
      // There is no note for a line, so what it says is part of the description.
      const { heading, texts: below } = texts.items[i];
      const description = [heading, item.description, ...below].filter(Boolean).join(" - ");
      lines.push(`      <DettaglioLinee>`);
      lines.push(`        <NumeroLinea>${i + 1}</NumeroLinea>`);
      lines.push(`        <Descrizione>${esc(descriptionText(description))}</Descrizione>`);
      lines.push(`        <Quantita>${decimal(quantity, 2)}</Quantita>`);
      lines.push(`        <PrezzoUnitario>${decimal(price, 2)}</PrezzoUnitario>`);
      lines.push(`        <PrezzoTotale>${amt(item.line_total)}</PrezzoTotale>`);
      lines.push(`        <AliquotaIVA>${amt(item.tax_rate)}</AliquotaIVA>`);
      lines.push(`      </DettaglioLinee>`);
    }

    // DatiRiepilogo (Tax summary)
    for (const tax of data.tax_breakdown) {
      lines.push(`      <DatiRiepilogo>`);
      lines.push(`        <AliquotaIVA>${amt(tax.tax_rate)}</AliquotaIVA>`);
      lines.push(`        <ImponibileImporto>${amt(tax.taxable_amount)}</ImponibileImporto>`);
      lines.push(`        <Imposta>${amt(tax.tax_amount)}</Imposta>`);
      lines.push(`        <EsigibilitaIVA>I</EsigibilitaIVA>`);
      lines.push(`      </DatiRiepilogo>`);
    }
    lines.push(`    </DatiBeniServizi>`);

    // DatiPagamento: what is left to pay, nothing on an invoice paid in advance.
    const due = data.total - (data.prepaid_amount ?? 0);
    if ((data.payment_terms || data.due_date) && amt(due) !== "0.00") {
      lines.push(`    <DatiPagamento>`);
      lines.push(`      <CondizioniPagamento>TP02</CondizioniPagamento>`);
      lines.push(`      <DettaglioPagamento>`);
      lines.push(`        <ModalitaPagamento>MP05</ModalitaPagamento>`);
      if (data.due_date) {
        lines.push(`        <DataScadenzaPagamento>${data.due_date}</DataScadenzaPagamento>`);
      }
      lines.push(`        <ImportoPagamento>${amt(due)}</ImportoPagamento>`);
      if (data.early_payment) {
        const { full_amount, reduced_amount, until } = data.early_payment;
        lines.push(
          `        <ScontoPagamentoAnticipato>${amt(full_amount - reduced_amount)}</ScontoPagamentoAnticipato>`,
        );
        lines.push(
          `        <DataLimitePagamentoAnticipato>${until}</DataLimitePagamentoAnticipato>`,
        );
      }
      lines.push(`      </DettaglioPagamento>`);
      lines.push(`    </DatiPagamento>`);
    }

    lines.push(`  </FatturaElettronicaBody>`);
    lines.push(`</p:FatturaElettronica>`);

    return lines.join("\n");
  }
}
