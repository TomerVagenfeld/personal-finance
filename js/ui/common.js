window.PF = window.PF || {};

PF.ui = (function () {
  function h(tag, attrs, children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") el.className = v;
      else if (k === "html") el.innerHTML = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    (children || []).forEach(c => {
      if (c == null) return;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return el;
  }

  function money(n) {
    const sign = n < 0 ? "-" : "";
    return sign + "₪" + Math.abs(n).toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function todayStr() {
    return PF.todayStr();
  }

  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  // A comment on a transaction, editable wherever the row is shown: the text
  // after 💬, or a faint 💬 to add one. Click, type, Enter (or click away) to
  // save; Esc to cancel; an empty comment removes it. Reads the row by id, so
  // a copy of the row (as some lists hold) still edits the real one.
  function comment(t) {
    const id = t.id;
    const current = () => ((PF.store.data.transactions.find(x => x.id === id) || t).comment || "");
    const wrap = h("span", { class: "txn-comment" });
    function show() {
      wrap.innerHTML = "";
      const text = current();
      wrap.classList.toggle("empty", !text);
      wrap.appendChild(h("button", { type: "button", class: "txn-comment-btn", title: text ? "ערוך הערה" : "הוסף הערה",
        "aria-label": text ? "ערוך הערה: " + text : "הוסף הערה",
        onclick: e => { e.stopPropagation(); edit(); } }, text ? ["💬 " + text] : ["💬"]));
    }
    function edit() {
      wrap.innerHTML = "";
      wrap.classList.remove("empty");
      const input = h("input", { type: "text", class: "txn-comment-input", value: current(), placeholder: "מה זה היה?", maxlength: "300" });
      let closed = false;
      const close = save => {
        if (closed) return;
        closed = true;
        if (save) PF.transactions.setComment(id, input.value);
        t.comment = current() || undefined;
        show();
      };
      input.addEventListener("keydown", e => {
        if (e.key === "Enter") { e.preventDefault(); close(true); }
        else if (e.key === "Escape") { e.preventDefault(); close(false); }
      });
      input.addEventListener("blur", () => close(true));
      input.addEventListener("click", e => e.stopPropagation());
      wrap.appendChild(input);
      input.focus();
    }
    show();
    return wrap;
  }

  function accountOptions(selectedId) {
    return PF.accounts.all().map(a =>
      h("option", { value: a.id, selected: a.id === selectedId || false }, [`${a.name} (${PF.ACCOUNT_TYPES[a.type]})`])
    );
  }

  function categoryOptions(kind, selectedId) {
    return PF.categories.all(kind).map(c =>
      h("option", { value: c.id, selected: c.id === selectedId || false }, [c.name])
    );
  }

  function cardOptions(selectedId) {
    return PF.cards.all().map(c =>
      h("option", { value: c.id, selected: c.id === selectedId || false }, [`${c.name} (${PF.CARD_TYPES[c.type]})`])
    );
  }

  // A category <select> with "+ קטגוריה חדשה..." built in, so you're never
  // blocked on a category that doesn't exist yet in whatever form you're
  // filling - income or expense, anywhere a category gets assigned.
  // Returns { el, getValue(), setKind(kind, selectedId) } rather than a bare
  // <select>, since picking "new" swaps in a text input in its place.
  function categoryPicker(kind, selectedId, onChange, blankLabel) {
    const NEW_VALUE = "__new__";
    let currentKind = kind;
    const select = h("select", {});
    const newInput = h("input", { type: "text", placeholder: "שם הקטגוריה החדשה - Enter לאישור", style: "display:none; margin-top:4px; width:100%" });
    const wrap = h("div", {}, [select, newInput]);

    function fillOptions(selId) {
      select.innerHTML = "";
      if (blankLabel) select.appendChild(h("option", { value: "", selected: !selId }, [blankLabel]));
      categoryOptions(currentKind, selId).forEach(o => select.appendChild(o));
      select.appendChild(h("option", { value: NEW_VALUE }, ["+ קטגוריה חדשה..."]));
    }
    fillOptions(selectedId);

    select.addEventListener("change", () => {
      if (select.value === NEW_VALUE) {
        newInput.style.display = "";
        newInput.value = "";
        newInput.focus();
      } else {
        newInput.style.display = "none";
        if (onChange) onChange(select.value);
      }
    });
    function commitNew() {
      const name = newInput.value.trim();
      newInput.style.display = "none";
      if (!name) { fillOptions(select.dataset.lastValue || ""); return; }
      const cat = PF.categories.add(name, currentKind);
      fillOptions(cat.id);
      if (onChange) onChange(cat.id);
    }
    newInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); commitNew(); } });
    newInput.addEventListener("blur", commitNew);

    return {
      el: wrap,
      getValue() { return select.value === NEW_VALUE ? "" : select.value; },
      setKind(newKind, selId) { currentKind = newKind; newInput.style.display = "none"; fillOptions(selId); }
    };
  }

  // A student <select> with "+ תלמיד/ה חדש/ה" (js/tutoring.js). Nothing is
  // created until resolve() is called, so a half-filled form leaves no
  // student behind. `newName` preselects "new" with that name.
  function studentPicker(selectedId, onChange, opts) {
    const NEW_VALUE = "__new__";
    const newName = (opts && opts.newName) || "";
    const select = h("select", {});
    const input = h("input", { type: "text", placeholder: "שם התלמיד/ה", value: newName, style: "margin-top:4px; width:100%" });
    const wrap = h("div", {}, [select, input]);
    function set(id, isNew) {
      select.innerHTML = "";
      select.appendChild(h("option", { value: "" }, ["בחרו תלמיד/ה"]));
      PF.tutoring.all().forEach(s => select.appendChild(h("option", { value: s.id }, [s.name])));
      select.appendChild(h("option", { value: NEW_VALUE }, ["+ תלמיד/ה חדש/ה..."]));
      select.value = isNew ? NEW_VALUE : id || "";
      input.style.display = isNew ? "" : "none";
    }
    set(selectedId, !selectedId && !!newName);
    select.addEventListener("change", () => {
      const isNew = select.value === NEW_VALUE;
      input.style.display = isNew ? "" : "none";
      if (isNew) input.focus();
      if (onChange) onChange(isNew ? "" : select.value);
    });
    return {
      el: wrap,
      getValue: () => (select.value === NEW_VALUE ? "" : select.value),
      newName: () => (select.value === NEW_VALUE ? input.value.trim() : ""),
      isNew: () => select.value === NEW_VALUE,
      resolve: () => (select.value === NEW_VALUE ? PF.tutoring.add(input.value) : PF.tutoring.byId(select.value)),
      set: id => { input.value = ""; set(id, false); },
      // As if picked by hand.
      choose: id => { input.value = ""; set(id, false); if (onChange) onChange(id); }
    };
  }

  // A plain object backed by localStorage under `key`, seeded from
  // `defaults` then overwritten by whatever was saved last time (browser-only
  // UI state - which filters/sort/grouping you last had open - never written
  // into the real data file). Call .save() after changing .state; call it
  // from one choke point (e.g. the top of your render function) rather than
  // after every single input, so nothing is missed.
  function persistentObject(key, defaults) {
    key = PF.profile.prefsPrefix + key; // the two apps keep separate view settings
    const state = { ...defaults };
    try {
      const raw = localStorage.getItem(key);
      if (raw) Object.assign(state, JSON.parse(raw));
    } catch (e) { /* private browsing etc. — just use defaults */ }
    function save() {
      try { localStorage.setItem(key, JSON.stringify(state)); } catch (e) { /* ignore */ }
    }
    return { state, save };
  }

  return { h, money, todayStr, toast, comment, accountOptions, categoryOptions, cardOptions, categoryPicker, studentPicker, persistentObject };
})();
