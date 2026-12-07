/**
 * Der Katalog: sortieren, nach Schlagwort eingrenzen, blaettern.
 *
 * DREI ANSICHTEN, EINE SEITE (seit 2026-12-07):
 *   - ohne Eingrenzung REGALE, eines je Art von Bewegung, und darin eine Karte
 *     je Bewegung - mehrere Fassungen liegen als Stapel aufeinander;
 *   - `?kind=` ein Regal ganz, weiter gefaltet;
 *   - `?motion=` ein Stapel aufgeschlagen: seine Fassungen einzeln.
 * Suche, Schlagwort und Person finden Clips wie bisher einzeln.
 *
 * Jede Eingrenzung steht in der ADRESSE, nicht in einem Zustand im Speicher.
 * Das ist der Grund, warum es hier kaum Code gibt: der Zurueck-Knopf, ein
 * neuer Tab und ein geteilter Link tun damit von selbst das Richtige, und die
 * Seite hat nur eine Aufgabe - lesen, was in der Adresse steht.
 */
(async () => {
  const { api, el, notice, entryCard, previewObserver } = AW;

  const sortBox = document.getElementById("sort");
  const shelvesBox = document.getElementById("shelves");
  const results = document.getElementById("results");
  const state = document.getElementById("state");
  const empty = document.getElementById("empty");
  const pager = document.getElementById("pager");
  const tagBar = document.getElementById("tag-bar");

  const params = new URLSearchParams(location.search);
  const sort = ["popular", "liked"].includes(params.get("sort")) ? params.get("sort") : "new";
  const activeTag = params.get("tag");
  const activeAuthor = params.get("author");
  const query = params.get("q");

  //  Art und Bewegung gelten nur ohne Suche - der Server haelt es genauso
  //  (CatalogWall.page). Mit Suche bleiben sie in der Adresse ohne Wirkung.
  const searching = Boolean(query || activeTag || activeAuthor);
  const activeKind = searching ? null : params.get("kind");
  const activeMotion = searching ? null : params.get("motion");
  const shelved = !searching && !activeKind && !activeMotion;

  /**
   * Eine Adresse mit geaenderten Teilen. `null` loescht einen Teil.
   *
   * Wer die Auswahl aendert, landet wieder auf Seite 1 - Seite 4 eines anderen
   * Filters ist fast immer leer. Wer ausdruecklich blaettert, nennt `page`
   * selbst, und dann gilt seine Angabe.
   */
  const linkTo = (changes) => {
    const next = new URLSearchParams(location.search);
    if (!("page" in changes)) next.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const search = next.toString();
    return "/" + (search ? "?" + search : "");
  };

  // ── Sortierung ───────────────────────────────────────────────────────
  //  Drei Fragen, nicht zwei: was ist neu, was wird benutzt, was gefaellt.
  //  "Benutzt" und "gemocht" laufen auseinander - ein solides Laufzyklus wird
  //  eingebaut, ein Salto bekommt Herzen.
  for (const [value, label] of [["new", "Newest"], ["popular", "Most used"], ["liked", "Most liked"]]) {
    sortBox.append(el("a", {
      class: sort === value ? "active" : null,
      href: linkTo({ sort: value === "new" ? null : value }),
    }, label));
  }

  // ── Schlagworte ──────────────────────────────────────────────────────
  //  Ein Suchfeld beantwortet nur Fragen, die jemand schon hat. Wer neu ist,
  //  hat keine - er will sehen, was da ist. Ohne Zahl an den Schlagworten
  //  (bis 2026-10-02 „emote 16"): sie sagt beim Stoebern nichts.
  api("GET", "/api/v1/overview").then((overview) => {
    if (!overview.tags.length) return;
    tagBar.hidden = false;
    tagBar.replaceChildren(
      //  "All" ist die ganze Wand - auch der Weg aus einem Regal oder einem
      //  aufgeschlagenen Stapel heraus, und dort darum nicht der gewaehlte.
      //  Die Sortierung eines Stapels hat seine Karte gesetzt, nicht der
      //  Besucher (paths.motion) - sie geht nicht mit hinaus.
      el("a", {
        class: "tag" + (activeTag || activeKind || activeMotion ? "" : " active"),
        href: linkTo({ tag: null, kind: null, motion: null, ...(activeMotion ? { sort: null } : {}) }),
      }, "All"),
      //  Ein Schlagwort ist eine Suche: Regal und Stapel gelten daneben
      //  nicht und sollen nicht in der Adresse stehen bleiben.
      ...overview.tags.map((entry) => el("a", {
        class: "tag" + (entry.tag === activeTag ? " active" : ""),
        href: linkTo({ tag: entry.tag, kind: null, motion: null }),
      }, entry.tag)),
    );
  }).catch(() => { /* Die Leiste ist Zugabe - ohne sie funktioniert der Katalog. */ });

  const nothingYet = () => el("div", { class: "empty" },
    el("p", {}, "Nothing shared yet. Yours could be the first."),
    el("a", { class: "button", href: "/share" }, "How sharing works"));

  // ── Regale ───────────────────────────────────────────────────────────
  //  Ohne Eingrenzung: je Art ein Regal, zwei Reihen hoch. Die Ueberschrift
  //  fuehrt ins ganze Regal; "Show all" steht nur da, wo es mehr gibt, als
  //  die zwei Reihen zeigen.
  if (shelved) {
    results.hidden = true;

    //  Die Form steht, bevor die Daten da sind - es sei denn, der Server
    //  hat die Regale schon ins HTML geschrieben (PageController).
    if (!shelvesBox.children.length) {
      const grid = el("div", { class: "grid" });
      AW.placeholderCards(grid, 8);
      shelvesBox.append(el("section", { class: "shelf" },
        el("div", { class: "shelf-head" }, el("h2", {}, el("span", { class: "ph-line short" }))), grid));
    }

    let list;
    try {
      list = await api("GET", "/api/v1/catalog/shelves" + (sort === "new" ? "" : "?sort=" + sort));
    } catch (e) {
      shelvesBox.replaceChildren();
      notice(empty, e.message, "error");
      return;
    }

    if (!list.shelves.length) {
      shelvesBox.replaceChildren();
      empty.replaceChildren(nothingYet());
      return;
    }

    const observer = previewObserver();
    const built = list.shelves.map((shelf) => {
      const href = linkTo({ kind: shelf.kind });
      const more = el("a", { class: "shelf-more", href, hidden: true }, "Show all " + shelf.total.toLocaleString());
      const grid = el("div", { class: "grid" }, ...shelf.items.map((entry) => entryCard(entry, observer)));
      return {
        shelf, more, grid,
        section: el("section", { class: "shelf" },
          el("div", { class: "shelf-head" }, el("h2", {}, el("a", { href }, shelf.title)), more),
          grid),
      };
    });
    shelvesBox.replaceChildren(...built.map((entry) => entry.section));

    //  ZWEI REIHEN, wie breit das Fenster auch ist. Das Gitter schneidet
    //  schon selbst ab (app.css, `.shelf .grid`); hier werden die Karten
    //  dahinter wirklich weggenommen, damit die Tabulatortaste nicht auf
    //  Karten landet, die niemand sieht.
    const ROWS = 2;
    const clamp = () => {
      for (const { shelf, more, grid } of built) {
        const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || 1;
        const room = columns * ROWS;
        [...grid.children].forEach((card, index) => { card.hidden = index >= room; });
        more.hidden = shelf.total <= Math.min(room, grid.children.length);
      }
    };
    clamp();
    new ResizeObserver(clamp).observe(shelvesBox);
    return;
  }

  // ── Ergebnisse ───────────────────────────────────────────────────────
  shelvesBox.hidden = true;

  const request = new URLSearchParams();
  for (const key of ["q", "tag", "author", "sort", "page"]) if (params.get(key)) request.set(key, params.get(key));
  if (activeKind) request.set("kind", activeKind);
  if (activeMotion) request.set("motion", activeMotion);
  request.set("size", "24");

  //  Die Form der Wand steht, bevor die Daten da sind - es sei denn, der
  //  Server hat die Karten schon ins HTML geschrieben (PageController).
  if (!results.children.length) AW.placeholderCards(results, 8);

  //  Die WAND, nicht die flache Liste: ohne Suche steht ein Pack als eine
  //  Karte da (CatalogWall). `/api/v1/packages` bleibt fuer die Workbench.
  let page;
  try {
    page = await api("GET", "/api/v1/catalog?" + request.toString());
  } catch (e) {
    results.replaceChildren();
    notice(empty, e.message, "error");
    return;
  }

  //  Was gerade gilt, steht neben der Sortierung - mit einem Weg heraus. Eine
  //  Einschraenkung, die man nicht sieht, liest sich als leerer Katalog.
  const filters = [];
  if (query) filters.push(["Search: " + query, linkTo({ q: null })]);
  if (activeTag) filters.push(["Tag: " + activeTag, linkTo({ tag: null })]);
  if (activeAuthor) filters.push(["By " + activeAuthor, linkTo({ author: null })]);

  //  Ein aufgeschlagener Stapel nennt sein Regal und fuehrt dorthin zurueck.
  //  Die Bewegung selbst steht schon in der Ueberschrift, das Regal bei
  //  `?kind=` auch - beides braucht keinen zweiten Ort. Die Namen schreibt
  //  der Server an `#state` (PageController).
  const up = activeMotion && activeKind && state.dataset.kind
    ? el("a", { class: "chip", href: linkTo({ motion: null, sort: null }) }, "All " + state.dataset.kind.toLowerCase())
    : null;

  //  Ohne Zaehlzeile daneben (bis 2026-10-02 „1 pack · 2 clips"): die Wand
  //  zeigt, was da ist.
  state.replaceChildren(...[
    up,
    ...filters.map(([label, href]) => el("a", { class: "chip removable", href, title: "Remove this filter" },
      label, el("span", { class: "chip-x" }, "×"))),
  ].filter(Boolean));

  if (page.items.length === 0) {
    results.replaceChildren();
    const narrowed = filters.length || activeKind || activeMotion;
    empty.replaceChildren(narrowed
      ? el("div", { class: "empty" },
          el("p", {}, "Nothing here matches that."),
          el("a", { class: "button", href: "/" }, "Show all clips"))
      : nothingYet());
    return;
  }

  const observer = previewObserver();
  results.replaceChildren(...page.items.map((entry) => entryCard(entry, observer)));

  // ── Weiter ───────────────────────────────────────────────────────────
  //  "Load more" haengt die naechste Seite an die Wand, statt die Seite zu
  //  wechseln. Mit "Previous / Next" fing jede Seite oben an, und die Karten
  //  der vorigen waren weg - beim Stoebern will man weiterscrollen, nicht
  //  blaettern. `?page=` in der Adresse gilt weiter als Einstieg; wer so
  //  hereinkommt, findet den Weg zurueck zum Anfang.
  const lastPage = Math.max(0, Math.ceil(page.total / page.size) - 1);
  let loaded = page.page;

  const status = el("span", { class: "faint small" });
  const more = el("button", { class: "ghost load-more", type: "button" }, "Load more");

  const sync = () => {
    const count = results.querySelectorAll(".card").length;
    status.textContent = count.toLocaleString() + " of " + page.total.toLocaleString();
    more.hidden = loaded >= lastPage;
  };

  more.addEventListener("click", async () => {
    more.disabled = true;
    more.textContent = "Loading…";
    try {
      request.set("page", String(loaded + 1));
      const next = await api("GET", "/api/v1/catalog?" + request.toString());
      loaded = next.page;
      results.append(...next.items.map((entry) => entryCard(entry, observer)));
    } catch (e) {
      AW.toastError(e);
    } finally {
      more.disabled = false;
      more.textContent = "Load more";
      sync();
    }
  });

  if (lastPage > 0) {
    pager.replaceChildren(...[
      page.page > 0 ? el("a", { class: "button ghost", href: linkTo({ page: null }) }, "Back to the start") : null,
      more,
      status,
    ].filter(Boolean));
    sync();
  }
})();
