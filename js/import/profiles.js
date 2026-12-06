window.PF = window.PF || {};

// Each profile: detect(workbook) -> true/false, parse(workbook) -> array of
// { date, amount, payee, type: 'expense'|'income', categoryNameSuggestion, notes, suggestTransfer }
PF.importProfiles = (function () {
  const P = PF.importParse;

  // Cal (כאל) credit card export — ויזה/מאסטרקארד, multi-month, has ענף category column.
  const calCard = {
    id: "cal_card",
    label: "כרטיס אשראי (כאל / ישראכרט רב-חודשי)",
    detect(wb) {
      return wb.SheetNames.some(name => {
        const rows = P.sheetRows(wb, name);
        return P.findHeaderRow(rows, ["תאריך עסקה", "שם בית עסק", "סכום חיוב", "ענף"]) >= 0;
      });
    },
    parse(wb) {
      const out = [];
      for (const name of wb.SheetNames) {
        const rows = P.sheetRows(wb, name);
        const headerIdx = P.findHeaderRow(rows, ["תאריך עסקה", "שם בית עסק", "סכום חיוב", "ענף"]);
        if (headerIdx < 0) continue;
        const header = rows[headerIdx];
        const dateCol = P.colIndex(header, "תאריך עסקה");
        const payeeCol = P.colIndex(header, "שם בית עסק");
        const txnAmountCol = P.colIndex(header, "סכום עסקה");
        const billedAmountCol = P.colIndex(header, "סכום חיוב");
        const branchCol = P.colIndex(header, "ענף");
        const notesCol = P.colIndex(header, "הערות");
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const dateRaw = row[dateCol];
          const date = P.parseIsraeliDate(dateRaw);
          if (!date) continue; // skip footer/legal rows
          const billed = row[billedAmountCol];
          const txnAmt = row[txnAmountCol];
          const billedBlank = billed == null || billed === "";
          const notes = row[notesCol] != null ? String(row[notesCol]).trim() : "";
          // A new credit purchase ("רכישה בקרדיט") first shows up as payment
          // 0 of N with no billed amount — nothing is charged this cycle. The
          // transaction-amount fallback below (meant for pending rows) would
          // otherwise count the FULL purchase price as spent.
          if (billedBlank && /תשלום 0 מתוך/.test(notes)) continue;
          const amount = !billedBlank ? Number(billed) : Number(txnAmt);
          if (!amount || isNaN(amount)) continue;
          out.push({
            date,
            amount: Math.abs(amount),
            type: amount < 0 ? "income" : "expense", // negative = refund/credit ("זיכוי") — reduces what's owed on the card, not a purchase
            payee: row[payeeCol] != null ? String(row[payeeCol]).trim() : "",
            categoryNameSuggestion: row[branchCol] != null ? String(row[branchCol]).trim() : null,
            notes
          });
        }
      }
      return out;
    },
    cardInfo: cardInfoFromTitle,
    // The statement's own "עסקאות לחיוב ב-DD/MM/YYYY: N ₪" line — the
    // card company's figure for the upcoming bill so far — plus the optional
    // "עסקאות בתהליך קליטה N ₪" line (purchases still being processed,
    // which land on the same bill).
    billTotal(wb) {
      const num = s => Number(s.replace(/,/g, ""));
      for (const name of wb.SheetNames) {
        const text = P.sheetRows(wb, name).slice(0, 6).map(r => r.filter(c => c != null).join(" ")).join(" ");
        const m = text.match(/לחיוב ב-?\s*[\d/.]+\s*:\s*(-?[\d,]+(?:\.\d+)?)/);
        if (!m) continue;
        const p = text.match(/בתהליך קליטה\s*:?\s*(-?[\d,]+(?:\.\d+)?)/);
        return Math.round((num(m[1]) + (p ? num(p[1]) : 0)) * 100) / 100;
      }
      return null;
    }
  };

  // Which physical card a single-card statement is for, from its title rows
  // ("...לכרטיס מאסטרקארד זהב עסקי המסתיים ב-1169") — so the import can tag
  // every row with the right card without the user having to pick it (rows
  // imported with no card picked were the main source of untagged spending).
  const CARD_NETWORKS = ["ויזה", "מאסטרקארד", "מסטרקארד", "אמריקן אקספרס", "דיינרס", "ישראכרט"];
  function cardInfoFromTitle(wb) {
    for (const name of wb.SheetNames) {
      const text = P.sheetRows(wb, name).slice(0, 6).map(r => r.filter(c => c != null).join(" ")).join(" ");
      // Fallback (Isracard titles have no "המסתיים ב"): a standalone 4-digit
      // number that isn't part of a date and isn't a 20xx year.
      const m = text.match(/המסתיים ב-?\s*(\d{4})/) ||
        [...text.matchAll(/(?<![\d/.,])(\d{4})(?![\d/.,])/g)].find(x => !/^20\d\d$/.test(x[1]));
      if (!m) continue;
      const network = CARD_NETWORKS.find(n => text.includes(n));
      return { digits: m[1], network: network === "מסטרקארד" ? "מאסטרקארד" : network || null };
    }
    return null;
  }

  // Cal (כאל) "פירוט עסקאות וזיכויים" — ALL cards on the account in one sheet,
  // one row per transaction, tagged with which physical card it was on (e.g.
  // "מאסטרקארד 1169", "ויזה 3256"). Different shape from the per-card `calCard`
  // profile above: single amount column (negative = credit/refund), no ענף
  // category column, but a כרטיס column — which is exactly what lets every row
  // get tagged with its real card automatically instead of one card per file.
  const calAllCards = {
    id: "cal_all_cards",
    label: "כרטיס אשראי (כאל - פירוט עסקאות וזיכויים, כל הכרטיסים)",
    detect(wb) {
      return wb.SheetNames.some(name => {
        const rows = P.sheetRows(wb, name);
        return P.findHeaderRow(rows, ["תאריך עסקה", "שם בית עסק", "כרטיס", "סוג עסקה"]) >= 0;
      });
    },
    parse(wb) {
      const out = [];
      for (const name of wb.SheetNames) {
        const rows = P.sheetRows(wb, name);
        const headerIdx = P.findHeaderRow(rows, ["תאריך עסקה", "שם בית עסק", "כרטיס", "סוג עסקה"]);
        if (headerIdx < 0) continue;
        const header = rows[headerIdx];
        const dateCol = P.colIndex(header, "תאריך עסקה");
        const payeeCol = P.colIndex(header, "שם בית עסק");
        const amountCol = P.colIndex(header, 'סכום בש"ח');
        const cardCol = cardColumn(header);
        // The same export for ONE card has no card column (only "מזהה כרטיס
        // בארנק דיגיטלי", a phone-wallet id) — the card is named in the title.
        const titleCard = cardCol < 0 ? cardInfoFromTitle(wb) : null;
        const txnTypeCol = P.colIndex(header, "סוג עסקה");
        const notesCol = P.colIndex(header, "הערות");
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const date = P.parseIsraeliDate(row[dateCol]);
          if (!date) continue; // skips the trailing "סה"כ עסקאות..." + legal rows
          const rawAmount = Number(row[amountCol]);
          if (!rawAmount || isNaN(rawAmount)) continue; // 0-amount rows are just informational (e.g. PayBox sub-purchases already billed via the periodic PayBox charge on this same card)
          const txnType = row[txnTypeCol] != null ? String(row[txnTypeCol]).trim() : "";
          const note = row[notesCol] != null ? String(row[notesCol]).trim() : "";
          // A new installment purchase reads "עסקה ב-3 תשלומים": this row is
          // payment 1 of 3, the rest come on the next bills.
          const inst = note.match(/עסקה ב-?\s*(\d+)\s*תשלומים/);
          out.push({
            date,
            amount: Math.abs(rawAmount),
            type: rawAmount < 0 ? "income" : "expense", // negative = credit/refund ("זיכוי")
            payee: row[payeeCol] != null ? String(row[payeeCol]).trim() : "",
            categoryNameSuggestion: null,
            cardNameSuggestion: cardCol >= 0 ? (row[cardCol] != null ? String(row[cardCol]).trim() : null)
              : titleCard ? `${titleCard.network || "כרטיס"} ${titleCard.digits}` : null,
            notes: [txnType, note].filter(Boolean).join(" - "),
            installmentIndex: inst ? 1 : undefined,
            installmentTotal: inst ? Number(inst[1]) : undefined
          });
        }
      }
      return out;
    },
    // Only for the one-card version of the file: the card, and what's on its
    // coming bill (every row in the file, pending ones included).
    cardInfo(wb) { return singleCard(wb) ? cardInfoFromTitle(wb) : null; },
    billTotal(wb) {
      if (!singleCard(wb)) return null;
      const rows = calAllCards.parse(wb);
      return Math.round(rows.reduce((s, r) => s + (r.type === "income" ? -r.amount : r.amount), 0) * 100) / 100;
    }
  };
  // The real card column is titled just "כרטיס" (not "מזהה כרטיס בארנק ...").
  function cardColumn(header) {
    return header.map(P.normHeader).findIndex(c => /^כרטיס(\s|$)/.test(c));
  }
  function singleCard(wb) {
    return wb.SheetNames.some(name => {
      const rows = P.sheetRows(wb, name);
      const i = P.findHeaderRow(rows, ["תאריך עסקה", "שם בית עסק", "כרטיס", "סוג עסקה"]);
      return i >= 0 && cardColumn(rows[i]) < 0;
    });
  }

  // Cal "כל הכרטיסים" export for one card account: a title row with
  // "ארבע ספרות אחרונות 1320", one sheet per currency (only the shekel sheet
  // is read — foreign-currency amounts aren't in shekels), and the columns
  // תאריך חיוב | תאריך העסקה | בית העסק | סכום העסקה | סכום החיוב.
  const CARD_ACCOUNT_HEADER = ["תאריך חיוב", "תאריך העסקה", "בית העסק", "סכום החיוב"];
  const calCardAccount = {
    id: "cal_card_account",
    label: "כרטיס אשראי (כאל - כל הכרטיסים, כרטיס אחד)",
    detect(wb) {
      return wb.SheetNames.some(name => P.findHeaderRow(P.sheetRows(wb, name), CARD_ACCOUNT_HEADER) >= 0);
    },
    parse(wb) {
      const out = [];
      for (const name of wb.SheetNames) {
        if (/דולר|אירו|מט"?ח/.test(name)) continue;
        const rows = P.sheetRows(wb, name);
        const headerIdx = P.findHeaderRow(rows, CARD_ACCOUNT_HEADER);
        if (headerIdx < 0) continue;
        const header = rows[headerIdx];
        const billCol = P.colIndex(header, "תאריך חיוב");
        const dateCol = P.colIndex(header, "תאריך העסקה");
        const payeeCol = P.colIndex(header, "בית העסק");
        const txnAmountCol = P.colIndex(header, "סכום העסקה");
        const billedCol = P.colIndex(header, "סכום החיוב");
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const date = P.parseIsraeliDate(row[dateCol]);
          if (!date) continue;
          const billed = row[billedCol];
          const amount = billed != null && billed !== "" ? Number(billed) : Number(row[txnAmountCol]);
          if (!amount || isNaN(amount)) continue;
          const billDate = P.parseIsraeliDate(row[billCol]);
          out.push({
            date,
            amount: Math.abs(amount),
            type: amount < 0 ? "income" : "expense",
            payee: row[payeeCol] != null ? String(row[payeeCol]).trim() : "",
            categoryNameSuggestion: null,
            notes: billDate ? `לחיוב ב-${billDate.slice(8, 10)}/${billDate.slice(5, 7)}` : "",
            billDate
          });
        }
      }
      return out;
    },
    cardInfo(wb) {
      for (const name of wb.SheetNames) {
        const text = P.sheetRows(wb, name).slice(0, 3).map(r => r.filter(c => c != null).join(" ")).join(" ");
        const m = text.match(/ספרות אחרונות\s*(\d{4})/);
        if (m) {
          const network = CARD_NETWORKS.find(n => text.includes(n));
          return { digits: m[1], network: network === "מסטרקארד" ? "מאסטרקארד" : network || null };
        }
      }
      return null;
    },
    // Rows on a bill that hasn't been charged yet.
    billTotal(wb) {
      const today = PF.todayStr();
      const rows = calCardAccount.parse(wb).filter(r => !r.billDate || r.billDate >= today);
      return Math.round(rows.reduce((s, r) => s + (r.type === "income" ? -r.amount : r.amount), 0) * 100) / 100;
    }
  };

  // Isracard single-month card export (e.g. card 7801) — no category column.
  const isracardCard = {
    id: "isracard_card",
    label: "כרטיס אשראי (ישראכרט - פירוט חודשי)",
    detect(wb) {
      return wb.SheetNames.some(name => {
        const rows = P.sheetRows(wb, name);
        return P.findHeaderRow(rows, ["תאריך רכישה", "שם בית עסק", "סכום חיוב"]) >= 0;
      });
    },
    parse(wb) {
      const out = [];
      for (const name of wb.SheetNames) {
        const rows = P.sheetRows(wb, name);
        const headerIdx = P.findHeaderRow(rows, ["תאריך רכישה", "שם בית עסק", "סכום חיוב"]);
        if (headerIdx < 0) continue;
        const header = rows[headerIdx];
        const dateCol = P.colIndex(header, "תאריך רכישה");
        const payeeCol = P.colIndex(header, "שם בית עסק");
        const txnAmountCol = P.colIndex(header, "סכום עסקה");
        const billedAmountCol = P.colIndex(header, "סכום חיוב");
        const notesCol = P.colIndex(header, "פירוט נוסף");
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const date = P.parseIsraeliDate(row[dateCol]);
          if (!date) continue; // skips the "סה"כ לחיוב" total row + legal text
          if (row[payeeCol] == null || String(row[payeeCol]).includes('סה"כ')) continue;
          const billed = row[billedAmountCol];
          const txnAmt = row[txnAmountCol];
          const amount = (billed != null && billed !== "") ? Number(billed) : Number(txnAmt);
          if (!amount || isNaN(amount)) continue;
          out.push({
            date,
            amount: Math.abs(amount),
            type: amount < 0 ? "income" : "expense", // negative = refund/credit — reduces what's owed on the card, not a purchase
            payee: String(row[payeeCol]).trim(),
            categoryNameSuggestion: null,
            notes: row[notesCol] != null ? String(row[notesCol]).trim() : ""
          });
        }
      }
      return out;
    },
    cardInfo: cardInfoFromTitle
  };

  // Known descriptions on the bank ledger that are really credit-card-company
  // settlements: the monthly bill for purchases already captured in detail
  // via the card imports above, or the card company paying a credit back
  // ("כרטיסי אשראי לי…" = כרטיסי אשראי לישראל, Cal's legal name). Imported
  // as card-settlement transfers: they move the bank balance but aren't
  // counted as expenses/income a second time.
  // NOTE: "ישראכרט בע"מ" (bare, no " - 1234" card-number suffix) is the Isracard
  // LOAN direct debit, not a card-purchase settlement — it's real spending,
  // tagged as a loan payment instead. Only the suffixed form
  // ("ישראכרט בע"מ - 7801") is a card settlement.
  const CARD_SETTLEMENT_PATTERNS = [/ישראכרט בע"?מ\s*-\s*\d/, /עפ"?י הרשאה כאל/, /^כאל/, /ויזה/, /מאסטרקארד/, /כרטיסי אשראי ל/];
  const LOAN_PAYMENT_PATTERNS = [/^ישראכרט בע"?מ$/];
  // "זיכוי מביט ..." = money moved from the Bit balance into this bank account —
  // a transfer between your own tracked accounts, not new income.
  const BIT_TRANSFER_PATTERNS = [/זיכוי מביט/];

  const bankLedger = {
    id: "bank_ledger",
    label: "בנק (תנועות עו\"ש)",
    detect(wb) {
      return wb.SheetNames.some(name => {
        const rows = P.sheetRows(wb, name);
        return P.findHeaderRow(rows, ["יתרה", "זכות", "חובה", "תיאור"]) >= 0;
      });
    },
    parse(wb) {
      const out = [];
      for (const name of wb.SheetNames) {
        const rows = P.sheetRows(wb, name);
        const headerIdx = P.findHeaderRow(rows, ["יתרה", "זכות", "חובה", "תיאור"]);
        if (headerIdx < 0) continue;
        const header = rows[headerIdx];
        const creditCol = P.colIndex(header, "זכות");
        const debitCol = P.colIndex(header, "חובה");
        const descCol = P.colIndex(header, "תיאור");
        const dateCol = P.colIndex(header, "תאריך ערך") >= 0 ? P.colIndex(header, "תאריך ערך") : P.colIndex(header, "תאריך");
        const refCol = P.colIndex(header, "אסמכתא");
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const date = P.parseIsraeliDate(row[dateCol]);
          if (!date) continue;
          const credit = row[creditCol];
          const debit = row[debitCol];
          const desc = row[descCol] != null ? String(row[descCol]).trim() : "";
          let amount, type;
          if (credit != null && credit !== "" && Number(credit) !== 0) {
            amount = Number(credit); type = "income";
          } else if (debit != null && debit !== "" && Number(debit) !== 0) {
            amount = Number(debit); type = "expense";
          } else continue;
          const looksLikeCardSettlement = CARD_SETTLEMENT_PATTERNS.some(re => re.test(desc));
          const looksLikeLoanPayment = !looksLikeCardSettlement && LOAN_PAYMENT_PATTERNS.some(re => re.test(desc));
          const looksLikeBitTransfer = !looksLikeCardSettlement && !looksLikeLoanPayment && BIT_TRANSFER_PATTERNS.some(re => re.test(desc));
          out.push({
            date,
            amount: Math.abs(amount),
            type,
            payee: desc,
            categoryNameSuggestion: looksLikeLoanPayment ? "הלוואה" : null,
            notes: refCol >= 0 && row[refCol] != null ? `אסמכתא ${row[refCol]}` : "",
            suggestTransfer: looksLikeCardSettlement,
            suggestLoanPayment: looksLikeLoanPayment,
            suggestBitTransfer: looksLikeBitTransfer
          });
        }
      }
      return out;
    }
  };

  // Mizrahi-Tefahot "יתרה ותנועות בחשבון" (AccountActivity.xls — really an HTML
  // table named .xls). Columns: תאריך | תאריך ערך | סוג תנועה | זכות | חובה |
  // יתרה בש"ח | אסמכתא, after a title and a "balance as of" block. Dates are
  // DD/MM/YY. The type column ends in "(י)" (direct channel) — dropped, so a
  // row typed by hand from the site matches its import.
  const MIZRAHI_HEADER = ["סוג תנועה", "זכות", "חובה"];
  const FEE_PATTERNS = [/^עמל[הת]/];
  const num = v => {
    if (typeof v === "number") return v;
    const n = Number(String(v == null ? "" : v).replace(/[,\s]/g, ""));
    return isFinite(n) ? n : 0;
  };
  const mizrahiAccount = {
    id: "mizrahi_account",
    label: "בנק מזרחי טפחות (יתרה ותנועות בחשבון)",
    detect(wb) {
      return wb.SheetNames.some(name => P.findHeaderRow(P.sheetRows(wb, name), MIZRAHI_HEADER) >= 0);
    },
    parse(wb) {
      const out = [];
      for (const name of wb.SheetNames) {
        const rows = P.sheetRows(wb, name);
        const headerIdx = P.findHeaderRow(rows, MIZRAHI_HEADER);
        if (headerIdx < 0) continue;
        const header = rows[headerIdx];
        const dateCol = P.colIndex(header, "תאריך"); // the first one: the posting date ("תאריך ערך" comes after and is usually blank)
        const descCol = P.colIndex(header, "סוג תנועה");
        const creditCol = P.colIndex(header, "זכות");
        const debitCol = P.colIndex(header, "חובה");
        const refCol = P.colIndex(header, "אסמכתא");
        for (let i = headerIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const date = P.parseIsraeliDate(row[dateCol]);
          if (!date) continue;
          const credit = num(row[creditCol]), debit = num(row[debitCol]);
          if (!credit && !debit) continue;
          const desc = String(row[descCol] == null ? "" : row[descCol]).replace(/\s*\(י\)\s*$/, "").trim();
          const card = CARD_SETTLEMENT_PATTERNS.some(re => re.test(desc));
          const loan = !card && LOAN_PAYMENT_PATTERNS.some(re => re.test(desc));
          out.push({
            date,
            amount: Math.abs(credit || debit),
            type: credit ? "income" : "expense",
            payee: desc,
            categoryNameSuggestion: loan ? "הלוואה" : (!credit && FEE_PATTERNS.some(re => re.test(desc))) ? "פיננסים" : null,
            notes: refCol >= 0 && row[refCol] != null && String(row[refCol]).trim() ? `אסמכתא ${String(row[refCol]).trim()}` : "",
            suggestTransfer: card,
            suggestLoanPayment: loan
          });
        }
      }
      return out;
    },
    // The balance the bank shows at the top ("יתרה בחשבון: 12,752.72 לתאריך - ..."),
    // to compare with the app's.
    statementBalance(wb) {
      for (const name of wb.SheetNames) {
        for (const row of P.sheetRows(wb, name).slice(0, 8)) {
          if (String(row[0] == null ? "" : row[0]).includes("יתרה בחשבון")) return { amount: num(row[1]), asOf: row[3] != null ? String(row[3]).trim() : "" };
        }
      }
      return null;
    }
  };

  const all = [calCard, calAllCards, calCardAccount, isracardCard, mizrahiAccount, bankLedger];

  function detectProfile(wb) {
    return all.find(p => p.detect(wb)) || null;
  }

  return { all, detectProfile, CARD_SETTLEMENT_PATTERNS, LOAN_PAYMENT_PATTERNS, BIT_TRANSFER_PATTERNS };
})();
