/* ──────────────────────────────────────────────────────────────────────────
   pd_csv.js — shared CSV parsing + column detection for the Geo Intelligence Suite.

   Replaces the per-tool `line.split(',')` parsers, which corrupt any row with a
   quoted comma (e.g. a net-sales column of "£1,358").

   Columns are detected by sniffing the values, with header text only as a
   tie-breaker, so a client CSV needs no configuration: whichever column holds
   real postcodes wins, whichever holds money becomes the value, and so on.

   Produces records of the shape:
     { postcode, name, value, valueRaw, group, ref }
   where `value` is a Number (or null) and the rest are strings (or null).
   Tools spread these into their result rows, so the extra fields survive
   geocoding and reach popups, exports and briefs automatically.
   ────────────────────────────────────────────────────────────────────────── */

(function () {
  'use strict';

  var FULL_PC = /^[A-Z]{1,2}\d{1,2}[A-Z]?\s*\d[A-Z]{2}$/i;
  var PC_IN_TEXT = /([A-Z]{1,2}\d{1,2}[A-Z]?\s*\d[A-Z]{2})/i;

  // ── Primitives ───────────────────────────────────────────────────────────

  function normalisePC(s) {
    if (!s) return null;
    var c = String(s).replace(/\s+/g, '').toUpperCase();
    if (c.length >= 5 && c.length <= 7) return c.slice(0, -3) + ' ' + c.slice(-3);
    return null;
  }

  function extractPC(s) {
    if (!s) return null;
    var m = String(s).match(PC_IN_TEXT);
    return m ? normalisePC(m[1]) : null;
  }

  function pcKey(pc) {
    return String(pc || '').replace(/\s+/g, '').toUpperCase();
  }

  /* Parse a money-ish string into a Number. Handles currency symbols, thousands
     separators, trailing/leading whitespace, and (1,234) negative notation. */
  function parseMoney(s) {
    if (s == null || s === '') return null;
    var t = String(s).trim();
    if (!t) return null;
    var neg = /^\(.*\)$/.test(t) || /^-/.test(t);
    t = t.replace(/[()\-]/g, '').replace(/[£$€,\s]/g, '');
    if (!t || !/^\d*\.?\d+$/.test(t)) return null;
    var n = parseFloat(t);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }

  function looksLikeMoney(s) {
    if (s == null || String(s).trim() === '') return false;
    // Require a currency marker, a thousands separator, or a plain number —
    // but reject bare codes like "TLH01" that parseMoney would also reject.
    return /^[\(\-]?\s*[£$€]?\s*[\d,]+(\.\d+)?\s*\)?$/.test(String(s).trim())
      && parseMoney(s) !== null;
  }

  // ── RFC 4180 parser ──────────────────────────────────────────────────────

  /* Split raw CSV text into an array of string arrays. Handles quoted fields,
     escaped quotes (""), embedded commas and newlines, and CRLF. Falls back to
     tab or semicolon delimiters when the first line clearly uses one. */
  function parseRows(text) {
    if (!text) return [];
    var src = String(text).replace(/^﻿/, '');
    var delim = sniffDelimiter(src);
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;

    while (i < src.length) {
      var ch = src[i];

      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++; continue;
      }

      if (ch === '"') { inQuotes = true; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++;
    }
    row.push(field);
    rows.push(row);

    return rows
      .map(function (r) { return r.map(function (c) { return c.trim(); }); })
      .filter(function (r) { return r.some(function (c) { return c !== ''; }); });
  }

  function sniffDelimiter(src) {
    var firstLine = src.split(/\r?\n/)[0] || '';
    var counts = { ',': 0, '\t': 0, ';': 0 };
    var inQ = false;
    for (var i = 0; i < firstLine.length; i++) {
      var ch = firstLine[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (!inQ && counts[ch] !== undefined) counts[ch]++;
    }
    var best = ',';
    Object.keys(counts).forEach(function (d) { if (counts[d] > counts[best]) best = d; });
    return best;
  }

  // ── Column detection ─────────────────────────────────────────────────────

  var HEADER_HINTS = {
    postcode: /post\s*code|postal|zip/i,
    name:     /salon|store|branch|outlet|practice|stockist|client|customer|account\s*name|company|business|\bname\b/i,
    value:    /sales|revenue|retail|turnover|spend|value|amount|total|net|gross|£|\$|€/i,
    group:    /^\s*(am|acc(ount)?\s*manager|manager|rep|bdm|owner|territory|agent|area\s*manager|sales\s*rep)\s*$/i,
    ref:      /acc(ount)?\s*(code|no|num|number|id)|^\s*(code|id|ref|reference)\s*$/i,
    // Enquiry / lead / job references, so an orders file can be matched back to
    // the enquiry it came from (e.g. "EL_Number", "Enquiry ID", "Lead Ref").
    refLead:  /^\s*(el|enq(uiry)?|lead|job)[\s_-]*(no|num|number|id|ref|reference)\s*$/i,
    // Strong name hint: a header that ends in "name" ("Site_Name", "Salon Name").
    nameEnd:  /(^|[\s_-])name\s*$/i,
    // Strong value hint, preferred over generic "amount"/"spend" columns.
    valueStrong: /sales|revenue|turnover|contract|order\s*value|^\s*value\s*$|[\s_-]value\s*$|net|gross|total/i,
    // Money columns that are part-payments or overheads, never the headline value.
    valueAvoid:  /vat|tax|deposit|interim|split|budget|cost|commission|duty|fee|price/i,
    // Customer identifiers, used with the postcode to count each customer once.
    custEmail:   /e-?mail/i,
    custPhone:   /phone|mobile|\btel\b|^tel|telephone|contact\s*(no|num|number)/i,
    custCompany: /company|business|organi[sz]ation|trading\s*name/i,
    custId:      /(customer|client|contact|account)[\s_-]*(id|no|num|number|ref|code)/i
  };

  var DATE_LIKE = /^\d{1,4}[-\/. ](\d{1,2}|[A-Za-z]{3,9})[-\/. ]\d{2,4}$/;

  function isHeaderRow(cells) {
    // A header row has no full postcode in it and no money-looking cell.
    var hasPC = cells.some(function (c) { return FULL_PC.test(c.replace(/\s+/g, ' ').trim()); });
    if (hasPC) return false;
    var hinted = cells.some(function (c) {
      return HEADER_HINTS.postcode.test(c) || HEADER_HINTS.name.test(c) ||
             HEADER_HINTS.value.test(c) || HEADER_HINTS.group.test(c);
    });
    return hinted;
  }

  function columnStats(rows, colCount) {
    var stats = [];
    for (var c = 0; c < colCount; c++) {
      var pc = 0, money = 0, filled = 0, distinct = {}, lenSum = 0, dates = 0;
      for (var r = 0; r < rows.length; r++) {
        var v = rows[r][c];
        if (v == null || v === '') continue;
        filled++;
        lenSum += v.length;
        distinct[v] = 1;
        if (FULL_PC.test(v)) pc++;
        if (looksLikeMoney(v)) money++;
        if (DATE_LIKE.test(v)) dates++;
      }
      stats.push({
        index: c,
        filled: filled,
        pcRatio: filled ? pc / filled : 0,
        moneyRatio: filled ? money / filled : 0,
        dateRatio: filled ? dates / filled : 0,
        distinct: Object.keys(distinct).length,
        avgLen: filled ? lenSum / filled : 0
      });
    }
    return stats;
  }

  /* Decide which column is which. Value sniffing leads; headers break ties.
     Each column is claimed at most once. */
  function detectColumns(headers, rows) {
    var colCount = 0;
    rows.forEach(function (r) { colCount = Math.max(colCount, r.length); });
    headers = headers || [];
    var stats = columnStats(rows, colCount);
    var taken = {};
    var out = { postcode: -1, name: -1, value: -1, group: -1, ref: -1, cust: -1 };

    function hdr(i) { return headers[i] || ''; }
    function claim(field, idx) {
      if (idx == null || idx < 0) return;
      out[field] = idx;
      taken[idx] = 1;
    }
    function free(s) { return !taken[s.index]; }

    // Postcode: the column that actually holds postcodes.
    var pcCands = stats.filter(free).filter(function (s) { return s.pcRatio >= 0.5; });
    pcCands.sort(function (a, b) {
      var d = b.pcRatio - a.pcRatio;
      if (d) return d;
      return (HEADER_HINTS.postcode.test(hdr(b.index)) ? 1 : 0) -
             (HEADER_HINTS.postcode.test(hdr(a.index)) ? 1 : 0);
    });
    if (pcCands.length) claim('postcode', pcCands[0].index);

    // Value: money-looking column, preferring a revenue-ish header.
    var valCands = stats.filter(free).filter(function (s) { return s.moneyRatio >= 0.6; });
    function valScore(s) {
      var h = hdr(s.index);
      if (!HEADER_HINTS.value.test(h)) return 0;
      if (HEADER_HINTS.valueAvoid.test(h)) return 1;
      return HEADER_HINTS.valueStrong.test(h) ? 3 : 2;
    }
    valCands.sort(function (a, b) {
      var d = valScore(b) - valScore(a);
      if (d) return d;
      return b.moneyRatio - a.moneyRatio;
    });
    if (valCands.length && HEADER_HINTS.value.test(hdr(valCands[0].index))) {
      claim('value', valCands[0].index);
    }

    // Group: low-cardinality text column with a manager-ish header.
    var grpCands = stats.filter(free).filter(function (s) {
      return HEADER_HINTS.group.test(hdr(s.index)) ||
             (s.filled > 0 && s.distinct > 1 && s.distinct <= Math.max(2, s.filled * 0.25) && s.avgLen <= 40);
    });
    grpCands.sort(function (a, b) {
      var ha = HEADER_HINTS.group.test(hdr(a.index)) ? 1 : 0;
      var hb = HEADER_HINTS.group.test(hdr(b.index)) ? 1 : 0;
      if (ha !== hb) return hb - ha;
      return a.distinct - b.distinct;
    });
    if (grpCands.length && HEADER_HINTS.group.test(hdr(grpCands[0].index))) {
      claim('group', grpCands[0].index);
    }

    // Customer identifier (email or phone): claimed before ref and name.
    var idHit = stats.filter(free).filter(function (s) { return HEADER_HINTS.custEmail.test(hdr(s.index)); });
    if (!idHit.length) idHit = stats.filter(free).filter(function (s) { return HEADER_HINTS.custPhone.test(hdr(s.index)); });
    if (idHit.length) claim('cust', idHit[0].index);

    // Ref: header hint only, as it is too easy to grab an arbitrary code column
    // otherwise. Enquiry/lead references win over account codes.
    var refLead = stats.filter(free).filter(function (s) { return HEADER_HINTS.refLead.test(hdr(s.index)); });
    var refHit = refLead.length ? refLead
      : stats.filter(free).filter(function (s) { return HEADER_HINTS.ref.test(hdr(s.index)); });
    if (refHit.length) claim('ref', refHit[0].index);

    // Name: header hint first. A header ending in "name" beats a looser match
    // (so "Site_Name" wins over "Tel_Customer_For_..."), and date columns never
    // qualify. Among strong matches the left-most column wins, as the primary
    // name usually comes first; among loose ones, the widest text.
    var nameCands = stats.filter(free).filter(function (s) {
      return s.pcRatio < 0.5 && s.moneyRatio < 0.6 && s.dateRatio < 0.5;
    });
    var strongName = nameCands.filter(function (s) { return HEADER_HINTS.nameEnd.test(hdr(s.index)); });
    if (strongName.length) {
      claim('name', strongName[0].index);
    } else {
      var namedHit = nameCands.filter(function (s) { return HEADER_HINTS.name.test(hdr(s.index)); });
      if (namedHit.length) {
        namedHit.sort(function (a, b) { return b.avgLen - a.avgLen; });
        claim('name', namedHit[0].index);
      }
    }

    // No email or phone: fall back to a company or customer ID column. These can
    // double as the display name, so they are not claimed exclusively.
    if (out.cust < 0) {
      var coHit = stats.filter(function (s) {
        return s.index !== out.postcode && HEADER_HINTS.custCompany.test(hdr(s.index));
      });
      if (!coHit.length) coHit = stats.filter(free).filter(function (s) { return HEADER_HINTS.custId.test(hdr(s.index)); });
      if (coHit.length) out.cust = coHit[0].index;
    }

    return out;
  }

  /* Customer identifiers are kept only as a short one-way hash: enough to tell
     whether two rows are the same customer, without storing the phone number
     or email itself (see GDPR-ASSESSMENT.md). */
  function normCust(v) {
    v = String(v == null ? '' : v).trim().toLowerCase();
    if (!v) return '';
    if (/@/.test(v)) return v.replace(/\s+/g, '');
    var digits = v.replace(/\D/g, '');
    if (digits.length >= 9 && digits.length >= v.replace(/\s/g, '').length * 0.7) {
      return digits.replace(/^(00)?44/, '').replace(/^0/, '');
    }
    return v.replace(/\b(ltd|limited|plc|llp|inc|co|the)\b/g, '').replace(/[^a-z0-9]/g, '');
  }
  function hashId(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return ('0000000' + (h >>> 0).toString(16)).slice(-8);
  }

  // ── Public entry point ───────────────────────────────────────────────────

  /* Parse CSV text into enriched records.
     Returns { records, columns, headers, hasName, hasValue, hasGroup, valueLabel, groupLabel }. */
  function records(text) {
    var rows = parseRows(text);
    var empty = {
      records: [], columns: {}, headers: [],
      hasName: false, hasValue: false, hasGroup: false,
      valueLabel: 'Value', groupLabel: 'Group', nameLabel: 'Name'
    };
    if (!rows.length) return empty;

    var headers = [];
    var dataRows = rows;
    if (isHeaderRow(rows[0])) { headers = rows[0]; dataRows = rows.slice(1); }
    if (!dataRows.length) return empty;

    var cols = detectColumns(headers, dataRows);
    var recs = [];

    for (var i = 0; i < dataRows.length; i++) {
      var parts = dataRows[i];
      var pc = null;

      if (cols.postcode >= 0) pc = normalisePC(parts[cols.postcode]) || extractPC(parts[cols.postcode]);
      if (!pc) {
        // Fall back to the old behaviour: first cell containing a postcode.
        for (var j = 0; j < parts.length && !pc; j++) pc = extractPC(parts[j]);
      }
      if (!pc) continue;

      var raw = cols.value >= 0 ? parts[cols.value] : null;
      recs.push({
        postcode: pc,
        name:     cols.name  >= 0 ? (parts[cols.name] || null)  : null,
        group:    cols.group >= 0 ? (parts[cols.group] || null) : null,
        ref:      cols.ref   >= 0 ? (parts[cols.ref] || null)   : null,
        value:    raw != null ? parseMoney(raw) : null,
        valueRaw: raw || null,
        cid:      cols.cust >= 0 && normCust(parts[cols.cust]) ? hashId(normCust(parts[cols.cust])) : null
      });
    }

    return {
      records: recs,
      columns: cols,
      headers: headers,
      hasName:  cols.name >= 0  && recs.some(function (r) { return r.name; }),
      hasValue: cols.value >= 0 && recs.some(function (r) { return r.value != null; }),
      hasGroup: cols.group >= 0 && recs.some(function (r) { return r.group; }),
      hasCust:  cols.cust >= 0 && recs.some(function (r) { return r.cid; }),
      custLabel:  cols.cust >= 0 ? (headers[cols.cust] || 'Customer ID') : null,
      nameLabel:  cols.name >= 0  ? (headers[cols.name] || 'Name')   : 'Name',
      valueLabel: cols.value >= 0 ? (headers[cols.value] || 'Value') : 'Value',
      groupLabel: cols.group >= 0 ? (headers[cols.group] || 'Group') : 'Group'
    };
  }

  // ── Helpers for tools ────────────────────────────────────────────────────

  /* Rebuild a meta object from records alone.

     Client builds restore saved datasets from localStorage, where the original
     parse metadata may be absent. Without this, a tool would read
     `meta.valueLabel` off null. Column labels can't be recovered from the
     records, so generic ones are used unless `saved` supplies the originals. */
  function metaFromRecords(recs, saved) {
    recs = recs || [];
    if (saved && saved.columns) return saved;
    var hasName  = recs.some(function (r) { return r && r.name; });
    var hasValue = recs.some(function (r) { return r && r.value != null; });
    var hasGroup = recs.some(function (r) { return r && r.group; });
    var hasRef   = recs.some(function (r) { return r && r.ref; });
    return {
      records: recs,
      columns: { postcode: 0, name: hasName ? 1 : -1, value: hasValue ? 2 : -1,
                 group: hasGroup ? 3 : -1, ref: hasRef ? 4 : -1 },
      headers: [],
      hasName: hasName, hasValue: hasValue, hasGroup: hasGroup,
      hasCust: recs.some(function (r) { return r && r.cid; }), custLabel: null,
      nameLabel: 'Name', valueLabel: 'Value', groupLabel: 'Group'
    };
  }

  /* True when a restored dataset predates column support: it has rows, but no
     saved metadata and no row carries a name, value or group. Such a dataset
     silently disables the new features, so tools surface a re-upload prompt. */
  function isStaleDataset(recs, saved) {
    if (saved && saved.columns) return false;
    if (!recs || !recs.length) return false;
    return !recs.some(function (r) {
      return r && (r.name || r.group || r.value != null || r.ref);
    });
  }

  /* Render (or remove) the re-upload notice above a given element.
     Idempotent — safe to call on every restore. */
  function showStaleNotice(show, anchorId, message) {
    var existing = document.getElementById('pd-stale-notice');
    if (!show) { if (existing) existing.remove(); return; }
    if (existing) return;
    var anchor = document.getElementById(anchorId);
    if (!anchor) return;
    var div = document.createElement('div');
    div.id = 'pd-stale-notice';
    div.style.cssText = 'margin:8px 0;padding:9px 11px;border:1px solid #f0a500;' +
      'background:#fff8e6;border-radius:6px;font-size:11px;line-height:1.5;color:#6b5600';
    div.innerHTML = '<strong>Re-upload to unlock new columns.</strong><br>' +
      (message || 'This saved dataset was created before salon name, revenue and ' +
                  'account manager support was added. Upload your CSV again to ' +
                  'enable them.');
    anchor.parentNode.insertBefore(div, anchor);
  }

  function groupsOf(recs) {
    var seen = {};
    (recs || []).forEach(function (r) { if (r && r.group) seen[r.group] = 1; });
    return Object.keys(seen).sort();
  }

  function sumValue(recs) {
    return (recs || []).reduce(function (a, r) { return a + (r && r.value != null ? r.value : 0); }, 0);
  }

  function fmtValue(n) {
    if (n == null || !isFinite(n)) return '';
    return '£' + Math.round(n).toLocaleString('en-GB');
  }

  /* Index records by normalised postcode. Postcodes can repeat (two salons at
     one postcode), so every key maps to an array. */
  function byPostcode(recs) {
    var m = {};
    (recs || []).forEach(function (r) {
      if (!r || !r.postcode) return;
      var k = pcKey(r.postcode);
      (m[k] = m[k] || []).push(r);
    });
    return m;
  }

  /* Escape one CSV field: quote it if it contains a delimiter, quote or newline. */
  function csvCell(v) {
    var s = (v == null ? '' : String(v));
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /* Serialise an array of arrays into CSV text, quoting where required. */
  function toCSV(rows) {
    return (rows || []).map(function (r) {
      return (r || []).map(csvCell).join(',');
    }).join('\n');
  }

  window.PDCSV = {
    parseRows: parseRows,
    records: records,
    metaFromRecords: metaFromRecords,
    isStaleDataset: isStaleDataset,
    showStaleNotice: showStaleNotice,
    detectColumns: detectColumns,
    normalisePC: normalisePC,
    extractPC: extractPC,
    pcKey: pcKey,
    parseMoney: parseMoney,
    groupsOf: groupsOf,
    sumValue: sumValue,
    fmtValue: fmtValue,
    byPostcode: byPostcode,
    csvCell: csvCell,
    toCSV: toCSV,
    normCust: normCust,
    hashId: hashId
  };
})();

/* ── Excel uploads and drag and drop (pd-excel-drop) ─────────────────────────
   Every tool reads uploads with FileReader.readAsText. Rather than change each
   upload handler, readAsText is taught to read .xlsx / .xls files: the
   workbook is opened with SheetJS and the sheet with the most postcodes is
   handed back as CSV text, so the tool sees exactly what a CSV would give it.
   Files can also be dropped anywhere on the page. */
(function () {
  if (window.__pdExcelDrop) return;
  window.__pdExcelDrop = true;

  var XLSX_SRC = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
  var EXCEL_RE = /\.(xlsx|xlsm|xlsb|xls)$/i;
  var _xlsxLoading = null;

  function loadXLSX() {
    if (window.XLSX && window.XLSX.read) return Promise.resolve(window.XLSX);
    if (_xlsxLoading) return _xlsxLoading;
    _xlsxLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = XLSX_SRC;
      s.onload = function () { resolve(window.XLSX); };
      s.onerror = function () { _xlsxLoading = null; reject(new Error('Could not load the Excel reader.')); };
      document.head.appendChild(s);
    });
    return _xlsxLoading;
  }

  /* Pick the sheet holding the most postcodes, as workbooks often open on a
     summary or instructions tab. */
  function workbookToCSV(XLSX, data) {
    var wb = XLSX.read(data, { type: 'array', cellDates: true });
    var best = '', bestScore = -1;
    wb.SheetNames.forEach(function (n) {
      var csv = XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false, dateNF: 'dd/mm/yyyy' });
      var score = 0;
      if (window.PDCSV) {
        var lines = csv.split('\n');
        for (var i = 0; i < lines.length && i < 3000; i++) if (PDCSV.extractPC(lines[i])) score++;
      }
      if (score > bestScore || (score === bestScore && csv.length > best.length)) { best = csv; bestScore = score; }
    });
    return best;
  }

  var _readAsText = FileReader.prototype.readAsText;
  FileReader.prototype.readAsText = function (blob, enc) {
    if (!blob || !EXCEL_RE.test(blob.name || '')) return _readAsText.call(this, blob, enc);
    var fr = this;
    function finish(type, result, err) {
      try { Object.defineProperty(fr, 'result', { value: result, configurable: true }); } catch (e) {}
      if (err) { try { Object.defineProperty(fr, 'error', { value: err, configurable: true }); } catch (e) {} }
      fr.dispatchEvent(new ProgressEvent(type));
      fr.dispatchEvent(new ProgressEvent('loadend'));
    }
    loadXLSX().then(function (XLSX) {
      var inner = new FileReader();
      inner.onload = function (e) {
        try { finish('load', workbookToCSV(XLSX, new Uint8Array(e.target.result))); }
        catch (err) { alert('Sorry, that Excel file could not be read. Try saving it as CSV.'); finish('error', null, err); }
      };
      inner.onerror = function () { finish('error', null, inner.error); };
      inner.readAsArrayBuffer(blob);
    }).catch(function (err) {
      alert('The Excel reader could not be loaded (check your connection), so please save the file as CSV and try again.');
      finish('error', null, err);
    });
  };

  // ── Drag and drop anywhere ────────────────────────────────────────────────
  function isDataInput(el) {
    if (!el || el.type !== 'file') return false;
    var a = (el.getAttribute('accept') || '').toLowerCase();
    return !a || a.indexOf('csv') >= 0 || a.indexOf('xls') >= 0;
  }
  function inputsIn(root) {
    return Array.prototype.filter.call(root.querySelectorAll('input[type=file]'), isDataInput);
  }
  /* The upload box nearest to where the file was dropped, else the first one
     on the page. */
  function targetInput(el) {
    for (var n = el; n && n !== document; n = n.parentNode) {
      if (n.nodeType !== 1) continue;
      if (isDataInput(n)) return n;
      var found = inputsIn(n);
      if (found.length) return found[0];
    }
    var all = inputsIn(document);
    return all[0] || null;
  }
  function hasFiles(e) {
    var t = e.dataTransfer && e.dataTransfer.types;
    return t && Array.prototype.indexOf.call(t, 'Files') >= 0;
  }

  var banner = null, depth = 0;
  function showBanner(on) {
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'pd-drop-banner';
      banner.textContent = 'Drop your CSV or Excel file to load it';
      banner.style.cssText = 'position:fixed;inset:10px;z-index:99990;border:3px dashed #aec90b;border-radius:14px;' +
        'background:rgba(76,86,92,.18);display:none;align-items:flex-start;justify-content:center;pointer-events:none;' +
        'font:600 15px "DM Sans",system-ui,sans-serif;color:#fff;padding-top:24px';
      banner.innerHTML = '<span style="background:#4c565c;padding:10px 18px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.25)">' +
        'Drop your CSV or Excel file to load it</span>';
      document.body.appendChild(banner);
    }
    banner.style.display = on ? 'flex' : 'none';
  }

  window.addEventListener('dragenter', function (e) {
    if (!hasFiles(e) || !inputsIn(document).length) return;
    depth++; showBanner(true);
  });
  window.addEventListener('dragleave', function (e) {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) showBanner(false);
  });
  window.addEventListener('dragover', function (e) {
    if (hasFiles(e) && inputsIn(document).length) e.preventDefault();
  });
  window.addEventListener('drop', function (e) {
    depth = 0; showBanner(false);
    if (!hasFiles(e)) return;
    // An upload box with its own drop handler has already dealt with it.
    if (e.defaultPrevented) return;
    e.preventDefault();
    var f = e.dataTransfer.files;
    if (!f || !f.length) return;
    var input = targetInput(e.target);
    if (!input) return;
    try {
      var dt = new DataTransfer();
      dt.items.add(f[0]);
      input.files = dt.files;
    } catch (err) { return; }
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // The launcher's Your Data card saves on a button press, so press it.
    if (input.id === 'pd-new-file' && typeof window.pdLauncherUpload === 'function') window.pdLauncherUpload();
  });
})();
