// Gemeinsam fuer alle Seiten: API-Aufrufe, CSRF, Abmelden und ein paar
// Helfer zum Bauen von DOM. Kopf und Fuss kommen NICHT mehr von hier -
// sie stehen im ausgelieferten HTML (templates/fragments/shell.html).
// Kein Framework, kein Build-Schritt, kein CDN - die Content Security Policy
// erlaubt nur Skripte von dieser Adresse.

const AW = (() => {
  /**
   * Wo dieses Skript liegt - `/assets/v/<commit>/`, mit Schraegstrich am Ende.
   * Nachgeladene Module muessen unter DERSELBEN Version geholt werden, sonst
   * mischt eine Seite zwei Staende (siehe StaticAssets.kt). Gelesen wird es aus
   * der eigenen Adresse, solange das Skript noch laeuft: `currentScript` ist
   * nur waehrend der ersten Ausfuehrung gesetzt.
   */
  const assetBase = (() => {
    const src = document.currentScript && document.currentScript.src;
    return src ? src.replace(/[^/]*$/, "") : "/assets/";
  })();

  function cookie(name) {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : null;
  }

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  async function api(method, path, body) {
    const headers = { Accept: "application/json" };
    const init = { method, headers, credentials: "same-origin" };

    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    // CSRF: Spring legt XSRF-TOKEN als Cookie ab und erwartet es als Header zurück.
    if (method !== "GET") {
      const token = cookie("XSRF-TOKEN");
      if (token) headers["X-XSRF-TOKEN"] = token;
    }

    const response = await fetch(path, init);
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }

    if (!response.ok) {
      const error = data && data.error ? data.error : { code: "http-" + response.status, message: fallbackMessage(response.status) };
      throw new ApiError(response.status, error.code, error.message);
    }
    return data;
  }

  /**
   * Was ein Mensch lesen soll, wenn der Server keinen eigenen Satz mitschickt.
   * "Request failed (401)" stand vorher in jeder Meldung - richtig, aber fuer
   * niemanden ausser dem Entwickler lesbar.
   */
  function fallbackMessage(status) {
    if (status === 401) return "Your sign-in has ended. Sign in again to do that.";
    if (status === 403) return "You are not allowed to do that.";
    if (status === 404) return "That is not there anymore.";
    if (status === 429) return "Too many tries. Wait a moment and try again.";
    if (status >= 500) return "The community is having trouble right now. Try again in a moment.";
    return "That did not work (" + status + ").";
  }

  // Ein GET vorab, damit das CSRF-Cookie sicher gesetzt ist, bevor ein POST folgt.
  async function ensureCsrf() {
    if (!cookie("XSRF-TOKEN")) await fetch("/api/v1/status", { credentials: "same-origin" });
  }

  /**
   * Wer hier ist - oder null.
   *
   * OB jemand angemeldet ist, steht schon im Dokument: der Server setzt
   * `data-signed-in` am <body>, weil er es ohnehin weiss. Abgemeldet wird
   * deshalb gar nicht erst gefragt. Das spart nicht nur einen Rundweg je
   * Seitenaufruf - es nimmt auch den roten 401-Eintrag aus der Konsole, den
   * bis hierher JEDER Besucher auf JEDER Seite zu sehen bekam, sobald er sie
   * oeffnete. Ein abgefangener Fehler bleibt ein Fehler im Protokoll des
   * Browsers, und wer die Konsole aufmacht, liest ihn als Stoerung.
   *
   * WAS jemand heisst, steht dort nicht - dafuer bleibt der Aufruf.
   */
  let mePromise = null;
  function me() {
    if (!mePromise) {
      mePromise = document.body.dataset.signedIn === "true"
        ? api("GET", "/api/v1/me").catch((e) => (e.status === 401 ? null : Promise.reject(e)))
        : Promise.resolve(null);
    }
    return mePromise;
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function notice(container, message, kind) {
    container.replaceChildren(el("div", { class: "notice " + (kind || "") }, message));
  }

  function formatDuration(seconds) {
    return seconds < 10 ? seconds.toFixed(2) + " s" : seconds.toFixed(1) + " s";
  }

  function formatDate(iso) {
    return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  /**
   * "3 days ago" statt "17. Sept. 2026".
   *
   * An einem Kommentar zaehlt der Abstand, nicht das Datum - "gestern" sagt,
   * ob das Gespraech laeuft, ein Datum sagt es nicht. Ab einem Monat kippt es
   * zurueck aufs Datum: dann ist "vor 43 Tagen" eine Rechenaufgabe.
   */
  function formatRelative(iso) {
    const then = new Date(iso);
    const seconds = Math.round((Date.now() - then.getTime()) / 1000);
    if (seconds < 45) return "just now";

    const units = [
      ["minute", 60], ["hour", 3600], ["day", 86400], ["week", 604800],
    ];
    let label = null;
    for (const [unit, size] of units) {
      const value = Math.floor(seconds / size);
      if (value < 1) break;
      if (unit === "week" && value > 4) break;
      label = [unit, value];
    }
    if (!label) return formatDate(iso);
    const [unit, value] = label;
    return value === 1 ? "1 " + unit + " ago" : value + " " + unit + "s ago";
  }

  /**
   * Text in die Zwischenablage. Der Rueckweg ueber ein Hilfs-<textarea> ist
   * fuer Browser da, die `navigator.clipboard` nur auf https anbieten - die
   * Entwicklung laeuft auf http://localhost.
   */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const field = el("textarea", { style: "position:fixed;opacity:0" });
      field.value = text;
      document.body.append(field);
      field.select();
      const ok = document.execCommand("copy");
      field.remove();
      return ok;
    }
  }

  // ── Rueckmeldung ─────────────────────────────────────────────────────

  let toastRegion = null;

  /**
   * Eine kurze Meldung am unteren Rand, die von selbst wieder geht.
   *
   * WARUM. Rueckmeldung kam bisher auf drei Wegen: als Kasten an einer Stelle
   * der Seite (`notice`), als ausgetauschter Tooltip ("Link copied" - den sah
   * nur, wer mit der Maus darueber stand, und kein Vorleser) oder gar nicht:
   * ein Herz auf einer Karte, das am Server scheiterte, schwieg. Jetzt gibt es
   * einen Ort fuer "das hat geklappt" und "das nicht", und er wird vorgelesen.
   *
   * `kind` ist "ok", "error" oder leer; `action` ein `{ label, run }` fuer
   * einen Knopf in der Meldung. Zurueck kommt eine Funktion, die sie schliesst.
   * Mehr als drei stehen nie da - die aelteste geht zuerst.
   */
  function toast(message, options = {}) {
    if (!toastRegion) {
      toastRegion = el("div", { class: "toasts", role: "status", "aria-live": "polite" });
      document.body.append(toastRegion);
    }

    const kind = options.kind || "";
    const item = el("div", { class: "toast" + (kind ? " " + kind : "") },
      icon(kind === "error" ? "alert" : "check"), el("span", { class: "toast-text" }, message));

    let timer = null;
    let gone = false;
    const dismiss = () => {
      if (gone) return;
      gone = true;
      clearTimeout(timer);
      item.classList.add("leaving");
      //  Nach der Ausblende-Zeit entfernen, nicht auf `transitionend` warten:
      //  bei reduzierter Bewegung gibt es keinen Uebergang, und das Ereignis
      //  kaeme nie.
      setTimeout(() => item.remove(), 220);
    };

    if (options.action) {
      const action = el("button", { type: "button", class: "toast-action" }, options.action.label);
      action.addEventListener("click", () => { dismiss(); options.action.run(); });
      item.append(action);
    }

    //  Wer die Meldung mit der Maus festhaelt, will sie lesen.
    const arm = () => { timer = setTimeout(dismiss, options.duration || (kind === "error" ? 6000 : 3200)); };
    item.addEventListener("mouseenter", () => clearTimeout(timer));
    item.addEventListener("mouseleave", arm);

    toastRegion.append(item);
    while (toastRegion.children.length > 3) toastRegion.firstElementChild.remove();
    arm();
    return dismiss;
  }

  /** Den Fehler einer Handlung melden, die keinen eigenen Platz auf der Seite hat. */
  function toastError(error) {
    toast(error && error.message ? error.message : "Something went wrong.", { kind: "error" });
  }

  let dialogCount = 0;

  /**
   * Eine Rueckfrage im Stil der Seite statt `window.confirm`.
   *
   * Der Browser-Kasten sah auf jeder Plattform anders aus, trug die Adresse
   * statt einer Ueberschrift und konnte keinen Knopf "Delete" heissen - er
   * hiess immer "OK". Hier steht auf dem Knopf, was passiert.
   *
   * `typeToConfirm` verlangt ein getipptes Wort, bevor der Knopf aufgeht - die
   * zweite Huerde fuer Endgueltiges (Konto schliessen). Antwort: true/false.
   *
   * Aufgeraeumt wird ueber EINE Stelle (`finish`), nicht ueber das
   * `close`-Ereignis - Begruendung bei [collectionDialog].
   */
  function confirmDialog({ title, body, confirm = "OK", cancel = "Cancel", danger = false, typeToConfirm = null }) {
    return new Promise((resolve) => {
      const id = "aw-confirm-" + (++dialogCount);
      const typed = typeToConfirm
        ? el("input", { type: "text", autocomplete: "off", spellcheck: "false" })
        : null;
      const yes = el("button", { type: "submit", class: danger ? "danger" : "primary" }, confirm);
      //  `cancel: null` macht aus der Rueckfrage eine Mitteilung mit einem Knopf.
      const no = cancel === null ? null : el("button", { type: "button", class: "ghost" }, cancel);

      const paragraphs = (Array.isArray(body) ? body : [body]).filter(Boolean)
        .map((part) => (typeof part === "string" ? el("p", { class: "muted" }, part) : part));

      const form = el("form", {},
        el("h2", { id }, title),
        paragraphs,
        typed ? el("label", { class: "field" },
          el("span", {}, "Type ", el("strong", {}, typeToConfirm), " to confirm"), typed) : null,
        el("div", { class: "dialog-actions" }, no, yes));

      const dialog = el("dialog", { class: "sheet", "aria-labelledby": id }, form);
      document.body.append(dialog);

      let done = false;
      const finish = (answer) => {
        if (done) return;
        done = true;
        dialog.close();
        dialog.remove();
        resolve(answer);
      };

      if (typed) {
        yes.disabled = true;
        typed.addEventListener("input", () => { yes.disabled = typed.value.trim() !== typeToConfirm; });
      }

      if (no) no.addEventListener("click", () => finish(false));
      dialog.addEventListener("cancel", (event) => { event.preventDefault(); finish(false); });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!yes.disabled) finish(true);
      });

      dialog.showModal();
      //  Bei etwas Endgueltigem steht der Fokus auf "Abbrechen": ein
      //  versehentliches Enter soll nichts loeschen.
      (typed || (danger && no ? no : yes)).focus();
    });
  }

  /** Eine Adresse kopieren und sagen, ob es geklappt hat. */
  async function copyLink(url) {
    const ok = await copyText(url);
    toast(ok ? "Link copied" : "Could not copy the link", { kind: ok ? "ok" : "error" });
    return ok;
  }

  function param(name) {
    return new URLSearchParams(location.search).get(name);
  }

  /**
   * Die Adressen der Seiten - dieselben Wege wie `PortalPaths` auf dem
   * Server. Seit 2026-11-22 ohne `.html`: was eine Seite ausmacht, steht im
   * Pfad (`/clip/<slug>`), Ansichten derselben Seite bleiben Abfrage
   * (`/u/<handle>?tab=collections`). Die alten Adressen leiten weiter.
   */
  const paths = {
    clip: (slug) => "/clip/" + encodeURIComponent(slug),
    pack: (slug) => "/pack/" + encodeURIComponent(slug),
    collection: (slug) => "/collection/" + encodeURIComponent(slug),
    profile: (handle) => "/u/" + encodeURIComponent(handle),
    //  Die Fassungen einer Bewegung - eine Ansicht des Katalogs, deshalb
    //  Abfrage und kein Pfad. Die meistbenutzte zuerst: wer einen Stapel
    //  aufschlaegt, will wissen, welche die anderen nehmen.
    motion: (kind, key) => "/?kind=" + encodeURIComponent(kind) + "&motion=" + encodeURIComponent(key) + "&sort=popular",
  };

  /** Der Schluessel der Seite aus ihrem Pfad: `/clip/<slug>` -> slug. */
  function pathKey() {
    const part = location.pathname.split("/")[2];
    return part ? decodeURIComponent(part) : null;
  }

  /**
   * Wohin "Sign in" fuehrt - oder null, wenn dieses Portal keine Anmeldung hat.
   *
   * Der Weg stand an fuenf Stellen fest verdrahtet auf Discord. Auf einem
   * Server ohne Discord-Zugangsdaten landet das bei `?client_id=unset`, und
   * Discord antwortet mit "Invalid Form Body" - eine Fehlerseite ohne Ausweg
   * (Befund B6). Der Server nennt den Weg jetzt im Kopf der Seite.
   */
  const signInUrl = document.querySelector('meta[name="aw-signin"]')?.content || null;

  /**
   * Der Knopf dazu. Ohne Anmeldeweg wird daraus ein Satz statt eines Knopfes,
   * der nirgendwohin fuehrt.
   */
  function signInButton(label, primary) {
    if (!signInUrl) return el("span", { class: "faint small" }, "Sign-in is not set up on this portal.");
    return el("a", { class: "button" + (primary ? " primary" : ""), href: signInUrl }, label);
  }

  /**
   * Abmelden. Der Knopf kommt jetzt fertig aus der Vorlage; hier haengt nur
   * noch die Handlung daran.
   */
  async function signOut() {
    await ensureCsrf();
    await fetch("/logout", { method: "POST", credentials: "same-origin", headers: { "X-XSRF-TOKEN": cookie("XSRF-TOKEN") || "" } });
    location.href = "/";
  }

  /**
   * Rueckweg nach der Anmeldung: der Anbieter landet auf "/", der Code der
   * Workbench-Anmeldung wartet in der Sitzung.
   *
   * Frueher hing das am Bauen des Rahmens und damit an der Antwort von
   * `/api/v1/me`. Ob jemand angemeldet ist, steht jetzt schon im Dokument -
   * die Weiterleitung passiert also sofort statt nach einem Rundweg zum Server.
   */
  function resumePendingLink() {
    if (document.body.dataset.signedIn !== "true") return;

    const code = sessionStorage.getItem("aw-link-code");
    if (code && location.pathname !== "/link") {
      location.href = "/link?code=" + encodeURIComponent(code);
    }
  }

  /**
   * Die Clip-Karte. Sie stand in `pages/browse.js`, und als die Startseite
   * dieselbe Karte brauchte, war die Wahl: zweimal pflegen oder einmal hier.
   *
   * Auf der Vorschau steht die FIGUR, dieselbe wie auf der Clip-Seite und aus
   * demselben Blickwinkel. Dass das geht, obwohl eine Seite bis zu 24 Karten
   * zeigt, liegt an einem einzigen WebGL-Kontext, den sich alle Karten teilen
   * (`assets/card-stage.js`) - nicht an 24 Kontexten, die kein Browser
   * hergibt. Das Strichmaennchen bleibt der Rueckfall.
   */
  /**
   * Wer Bewegung reduziert haben will, bekommt sie reduziert.
   *
   * Eine Katalogseite sind bis zu 24 gleichzeitig laufende Figuren. Fuer
   * manche Menschen ist das keine Kleinigkeit, und das Betriebssystem sagt es
   * laengst - man muss nur hinhoeren.
   */
  const stillPreviews = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

  /**
   * Die Figur fuer die Karten liegt in einem Modul, und three.js liegt darin.
   * Geholt wird es erst, wenn wirklich eine Karte im Bild ist - wer die Regeln
   * liest oder sein Konto ansieht, laedt kein 3D.
   */
  let cardStageModule = null;
  function cardStage() {
    if (!cardStageModule) {
      cardStageModule = import(assetBase + "card-stage.js").catch((error) => {
        console.warn("[cards] no figure, drawing stick figures", error);
        return null;
      });
    }
    return cardStageModule;
  }

  let skeletonFallbackWarned = false;

  /**
   * Die Vorschau einer Karte: Daten holen, Figur aufbauen, und ab dann an- und
   * abschalten, je nachdem ob die Karte im Bild ist.
   */
  function cardPreview(canvas) {
    let viewer = null;
    let visible = true;
    let destroyed = false;

    //  Unsichtbar bis zum ersten Bild, dann einblenden (app.css, "Bewegung").
    canvas.classList.add("fade-in");

    api("GET", "/api/v1/packages/" + canvas.dataset.slug + "/preview")
      .then(async (preview) => {
        if (destroyed) return;
        //  Ein generischer Clip bekommt die Figur gar nicht erst zu sehen -
        //  auf seinem Skelett waere sie erfunden. Die Begruendung steht ganz
        //  bei `mountViewer` in viewer-ui.js.
        const stage = canvas.dataset.rig === "generic" ? null : await cardStage();
        if (stage) {
          try {
            //  Auf der Standardfigur des Betrachters (card-stage.js), nicht
            //  auf der des Erstellers.
            viewer = await stage.mountCardStage(canvas, preview, { autoplay: !stillPreviews });
          } catch (error) {
            //  Eine Vorschau, die sich nicht auf die Figur umrechnen laesst,
            //  bekommt ihr Strichmaennchen. Die Konsole bekommt eine Zeile,
            //  nicht 24.
            if (!skeletonFallbackWarned) {
              skeletonFallbackWarned = true;
              console.warn("[cards] falling back to the skeleton", error);
            }
          }
        }

        //  Waehrend des Wartens abgeraeumt: die Figur gleich wieder abbauen,
        //  sonst haengt sie an der gemeinsamen Flaeche, ohne je gezeigt zu werden.
        if (destroyed) {
          if (viewer) viewer.destroy();
          return;
        }

        if (!viewer) {
          viewer = new SkeletonViewer(canvas, preview, { interactive: false, autoplay: !stillPreviews });
        }

        //  Stillgestellt heisst nicht Frame 0: viele Clips fangen in der
        //  Ruhelage an, und ein Laufzyklus saehe dann aus wie jemand, der
        //  steht. Ein Viertel hinein steht fast immer eine Pose.
        if (stillPreviews) viewer.setTime(viewer.duration * 0.25);
        viewer.setVisible(visible);
      })
      .catch(() => canvas.replaceWith(el("div", { class: "viewer-empty" }, "No preview")));

    return {
      setVisible(on) {
        visible = on;
        if (viewer) viewer.setVisible(on);
      },
      destroy() {
        destroyed = true;
        if (viewer) viewer.destroy();
        viewer = null;
      },
    };
  }

  /**
   * Die Vorschauen unter `root` abbauen, bevor die Karten verschwinden.
   *
   * Eine Karte, die einfach aus dem DOM faellt, nimmt ihre Figur nicht mit:
   * die Szene haengt weiter an der gemeinsamen Flaeche (card-stage.js), und der
   * Beobachter haelt die Leinwand fest. Wer Karten ersetzt, ruft vorher das hier.
   */
  /**
   * Platzhalter in eine Wand stellen, solange sie laedt - dieselbe Form wie
   * eine Karte, damit beim Eintreffen nichts springt. Die echten Karten
   * ersetzen sie mit `replaceChildren`, dafuer braucht es keinen eigenen Schritt.
   */
  /**
   * EIN TAKT FUER ALLE SCHIMMER. Jede CSS-Animation beginnt, wenn ihr Element
   * entsteht - ersetzt eine lebende Karte einen Platzhalter, sprang der
   * Schimmer deshalb an den Anfang zurueck, und die Wand zuckte, obwohl
   * dort dasselbe Grau stand. Hier bekommen alle `aw-sheen`-Animationen
   * denselben Nullpunkt (den Beginn der Seite): der Schimmer laeuft ueber
   * jede neue Karte an genau der Stelle weiter, an der er gerade ist.
   *
   * `getAnimations()` rechnet ausstehende Stile selbst aus, deshalb genuegt
   * ein Takt spaeter - ohne requestAnimationFrame, das in einem
   * verdeckten Tab nie kaeme.
   */
  let sheenQueued = false;
  function syncSheen() {
    if (sheenQueued || !document.getAnimations) return;
    sheenQueued = true;
    setTimeout(() => {
      sheenQueued = false;
      for (const animation of document.getAnimations()) {
        if (animation.animationName === "aw-sheen" && animation.startTime !== 0) animation.startTime = 0;
      }
    }, 0);
  }

  function placeholderCards(container, count) {
    syncSheen();
    container.replaceChildren(...Array.from({ length: count }, () =>
      el("div", { class: "card placeholder", "aria-hidden": "true" },
        el("div", { class: "card-stage" }),
        el("div", { class: "card-body" },
          el("span", { class: "ph-line" }),
          el("span", { class: "ph-line short" })))));
  }

  /**
   * Graue Zeilen mit Bild davor, solange eine Liste laedt (app.css,
   * "Platzhalter beim Laden") - im Kasten unter der Glocke, in der Auswahl
   * unter dem Stern, auf einem Profil-Reiter. Wer die Liste fuellt, ersetzt
   * sie mit `replaceChildren`.
   */
  function skeletonRows(count) {
    return el("div", { class: "sk-rows", "aria-hidden": "true" },
      ...Array.from({ length: count }, () =>
        el("div", { class: "sk-row" },
          el("span", { class: "sk sk-circle" }),
          el("span", { class: "sk-row-lines" },
            el("span", { class: "sk sk-line" }),
            el("span", { class: "sk sk-line short" })))));
  }

  function releasePreviews(root) {
    root.querySelectorAll("canvas").forEach((canvas) => {
      if (canvas.__observer) canvas.__observer.unobserve(canvas);
      if (canvas.__preview) canvas.__preview.destroy();
      canvas.__preview = null;
    });
  }

  /**
   * WAS IM BILD IST, LAEUFT - der Rest ruht.
   *
   * Vorher meldete sich eine Karte beim ersten Erscheinen ab und lief von da
   * an fuer immer weiter. Wer zwei Seiten weit blaettert, hatte danach zwei
   * Dutzend Figuren im Ruecken, die fuer niemanden rechnen. Die Beobachtung
   * bleibt jetzt bestehen und schaltet in beide Richtungen.
   */
  function previewObserver() {
    return new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const canvas = entry.target;
        if (canvas.__preview) {
          canvas.__preview.setVisible(entry.isIntersecting);
        } else if (entry.isIntersecting) {
          canvas.__preview = cardPreview(canvas);
        }
      }
    }, { rootMargin: "300px" });
  }

  // ── Zeichen statt Woerter ────────────────────────────────────────────
  //  Ein Zeichen wird schneller erkannt als ein Wort gelesen, und es kostet
  //  ein Viertel der Breite. Der Preis ist, dass ein Zeichen falsch geraten
  //  werden kann - deshalb traegt JEDER Icon-Knopf hier seinen Satz mit sich
  //  (`data-tip` zeigt ihn beim Hovern, `aria-label` sagt ihn vor). Ein Icon
  //  ohne Tooltip ist ein Raetsel, keine Bedienung.
  //
  //  Alles aus EINEM Vorrat, im Strichstil der Navigation (24er Raster,
  //  1.7 Strichstaerke, currentColor). Gefuellt wird nur, was einen Zustand
  //  hat: ein gesetztes Herz, ein gesetzter Stern.
  const ICONS = {
    heart: '<path d="M12 20.3 4.8 13.1a4.6 4.6 0 0 1 6.5-6.5l.7.7.7-.7a4.6 4.6 0 0 1 6.5 6.5z"/>',
    star: '<path d="m12 4.5 2.3 4.7 5.2.8-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2-3.8-3.6 5.2-.8z"/>',
    comment: '<path d="M4 5h16v11H9.5L4 20z"/>',
    link: '<path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1"/><path d="M13.5 10.5a3.5 3.5 0 0 0-5 0L6 13a3.5 3.5 0 0 0 5 5l1-1"/>',
    flag: '<path d="M6 21V4"/><path d="M6 5h11l-2 3.5L17 12H6z"/>',
    follow: '<circle cx="9.5" cy="8" r="3.2"/><path d="M3.5 20c0-3.3 2.7-5.2 6-5.2s6 1.9 6 5.2"/><path d="M18.5 8v6"/><path d="M15.5 11h6"/>',
    following: '<circle cx="9.5" cy="8" r="3.2"/><path d="M3.5 20c0-3.3 2.7-5.2 6-5.2s6 1.9 6 5.2"/><path d="m16.5 10.5 2 2 4-4"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.2 6-5.2s6 1.9 6 5.2"/><path d="M16 5.4a3.2 3.2 0 0 1 0 5.2"/><path d="M18.4 14.9c1.7.6 2.6 2 2.6 5.1"/>',
    folder: '<path d="M4 6h5l2 2.5h9V19H4z"/>',
    plus: '<path d="M12 5.5v13"/><path d="M5.5 12h13"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.8v5.2"/><path d="M12 16.4v.1"/>',
    close: '<path d="m6.5 6.5 11 11"/><path d="m17.5 6.5-11 11"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    edit: '<path d="M5 19h3.2l8.6-8.6-3.2-3.2L5 15.8z"/><path d="m14 6.4 3.2 3.2"/>',
    trash: '<path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="m6.8 7 1 12.5h8.4l1-12.5"/>',
    download: '<path d="M12 4v10.5"/><path d="m8 11 4 4 4-4"/><path d="M5 19.5h14"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.2V12l3 2"/>',
    award: '<circle cx="12" cy="9" r="4.6"/><path d="m9.2 13.4-1.7 6.6 4.5-2.6 4.5 2.6-1.7-6.6"/>',
    share: '<path d="M12 4v11"/><path d="m8 8 4-4 4 4"/><path d="M5 14v5.5h14V14"/>',
    grid: '<path d="M4 4h6v6H4z"/><path d="M14 4h6v6h-6z"/><path d="M4 14h6v6H4z"/><path d="M14 14h6v6h-6z"/>',
    //  Drei Lagen uebereinander: dieselbe Bewegung in mehreren Fassungen.
    layers: '<path d="m12 4 8 4-8 4-8-4z"/><path d="m4 12 8 4 8-4"/><path d="m4 16 8 4 8-4"/>',
    //  Ein Stapel: zwei Blaetter hinter einem - das Zeichen der Pack-Karte.
    pack: '<rect x="3" y="9" width="12.5" height="11" rx="1.6"/><path d="M6.5 6h10.7a1.3 1.3 0 0 1 1.3 1.3V16"/><path d="M10 3h10.2a1.3 1.3 0 0 1 1.3 1.3V12.5"/>',
    dots: '<circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    user: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20c0-3.8 3.1-6 7-6s7 2.2 7 6"/>',
    //  Aufrufe unter einem Clip (clip.js) - ein Auge, wie bei jedem Video.
    eye: '<path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.9"/>',
    //  Direktnachrichten: ein Papierflieger, weil die Sprechblase schon der
    //  Kommentar ist. Dasselbe Zeichen steht im Kopf (shell.html).
    message: '<path d="M20.5 3.5 3.5 10.6l6.8 2.6 2.6 6.8z"/><path d="m20.5 3.5-10.2 9.7"/>',
    block: '<circle cx="12" cy="12" r="8.2"/><path d="m6.3 6.3 11.4 11.4"/>',
    back: '<path d="m14.5 6-6 6 6 6"/>',
    //  Das Discord-Zeichen - dieselbe Form wie auf der Anmeldeseite
    //  (fragments/signin.html). Eine Flaeche, kein Strich: siehe SOLID_ICONS.
    discord: '<path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.1 13.1 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.009c.12.1.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>',
  };

  //  Marken sind Flaechen. Als Strich gezeichnet zerfiele das Discord-Zeichen
  //  in Umrisslinien; diese Namen werden deshalb gefuellt statt gezogen.
  const SOLID_ICONS = new Set(["discord"]);

  /**
   * Der EINZIGE Weg, auf dem in dieser Datei Text zu DOM wird.
   *
   * Die Content Security Policy traegt `require-trusted-types-for 'script'`:
   * in Chromium wirft ab dort JEDE Zuweisung an innerHTML - und, was beim
   * ersten Versuch hier auffiel, auch `DOMParser.parseFromString`. Es gibt
   * keinen stillen Umweg; wer Text zu Markup machen will, muss es SAGEN, und
   * das hier ist die Stelle, an der es gesagt wird.
   *
   * WARUM EINE ERLAUBNIS UND NICHT NULL SINKS. Die Zeichen oben sind ein
   * fester Vorrat in dieser Datei - sie von Hand als Knoten zu bauen waere
   * moeglich, kostete dreissig Zeilen und sicherte nichts dazu. Der Gewinn
   * liegt woanders: `trusted-types aw-icons aw-hud` nennt in der Policy GENAU
   * ZWEI Namen, jeder darf einmal vergeben werden, und beide liegen in einem
   * Abschluss, an den von aussen niemand herankommt. Was heisst: ein
   * eingeschleuster Wert kann nirgends mehr zu Markup werden - nicht, weil
   * jede Stelle geprueft waere, sondern weil es keine zweite Stelle gibt.
   *
   * Darum nimmt diese Tuer auch keinen `name` entgegen und schlaegt nichts
   * nach: was durch sie geht, kommt aus ICONS, und ICONS steht direkt darueber.
   */
  const iconHtml = (() => {
    const pass = { createHTML: (markup) => markup };
    let policy = pass;
    try {
      if (window.trustedTypes) policy = window.trustedTypes.createPolicy("aw-icons", pass);
    } catch {
      //  Name nicht erlaubt oder schon vergeben - dann sind Policy und Code
      //  auseinandergelaufen. Die Seite soll trotzdem laden.
      policy = pass;
    }
    return (markup) => policy.createHTML(markup);
  })();

  /** Ein Zeichen aus dem Vorrat. `filled` fuellt die Flaeche - fuer Zustaende. */
  function icon(name, filled) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    node.setAttribute("viewBox", "0 0 24 24");
    const solid = SOLID_ICONS.has(name);
    node.setAttribute("class", "icon" + (filled ? " filled" : ""));
    node.setAttribute("aria-hidden", "true");
    node.setAttribute("fill", filled || solid ? "currentColor" : "none");
    node.setAttribute("stroke", solid ? "none" : "currentColor");
    node.setAttribute("stroke-width", "1.7");
    node.setAttribute("stroke-linejoin", "round");
    node.setAttribute("stroke-linecap", "round");
    node.innerHTML = iconHtml(ICONS[name] || "");
    return node;
  }

  /**
   * Ein Knopf, der aus einem Zeichen besteht.
   *
   * `tip` ist Pflicht: er wird zum Tooltip UND zur Vorlesefassung. Wer keinen
   * Satz dafuer hat, hat auch kein Icon dafuer.
   */
  /**
   * Der Thread im Discord-Schaufenster, als Knopf neben "Link kopieren" -
   * auf der Clip- und der Pack-Seite gleich. Wer den Clip geteilt hat, sieht
   * dort seinen eigenen Post; alle anderen reden dort mit. In einem neuen
   * Tab: Discord ist ein anderer Ort, das Portal soll offen bleiben.
   */
  function discordButton(url, isOwner) {
    const link = iconButton({
      name: "discord",
      tip: isOwner ? "Open the Discord post" : "Discuss on Discord",
      href: url,
    });
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    return link;
  }

  function iconButton({ name, tip, count, on, className, onClick, href }) {
    const attrs = {
      class: "icon-action" + (on ? " on" : "") + (className ? " " + className : ""),
      "data-tip": tip,
      "aria-label": tip,
      title: null,
    };

    const children = [icon(name, on), count === undefined || count === null
      ? null
      : el("span", { class: "count" }, String(count))];

    if (href) return el("a", { ...attrs, href }, children);

    const button = el("button", { ...attrs, type: "button" }, children);
    if (onClick) button.addEventListener("click", onClick);
    return button;
  }

  /**
   * Den Zustand eines Icon-Knopfes umschalten: gefuelltes Zeichen, neue Zahl.
   *
   * Ohne Zahl bekommt `replaceChildren` nur das Zeichen. Anders als `el`
   * uebergeht es kein `null`, sondern macht Text daraus: ein Like, das man
   * zuruecknimmt, stand danach als "null" neben dem Herz.
   */
  function setIconState(button, name, on, count) {
    button.classList.toggle("on", !!on);
    if (count === undefined || count === null) button.replaceChildren(icon(name, on));
    else button.replaceChildren(icon(name, on), el("span", { class: "count" }, String(count)));
  }

  // ── Ein Kasten, der an etwas haengt ──────────────────────────────────

  let openPopover = null;

  /**
   * Ein kleiner Kasten unter einem Knopf - fuer die Sammlungsauswahl.
   *
   * Er haengt am <body> und nicht im Knopf: die Karte hat `overflow: hidden`
   * und wuerde ihn abschneiden. Es gibt immer nur einen; ein Klick daneben,
   * Escape oder Scrollen schliesst ihn.
   */
  function popover(anchor, content) {
    closePopover();

    const box = el("div", { class: "popover" }, content);
    document.body.append(box);

    const rect = anchor.getBoundingClientRect();
    const width = box.offsetWidth;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);

    //  Nach unten, sonst nach oben - aber nur, wenn er dort auch GANZ
    //  hinpasst. Vorher klappte er nach oben, sobald unten der Platz fehlte,
    //  und lief dabei ueber den Rand: bei 455 px Hoehe stand die Download-
    //  Liste bei top -176, und ihre erste Zeile (.awclip) war nicht zu
    //  erreichen. Oben endet der Platz am Kopf der Seite, der liegt darueber.
    const header = document.querySelector(".site-header");
    const ceiling = Math.max(8, (header ? header.getBoundingClientRect().bottom : 0) + 8);
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 8 - ceiling;
    const height = box.offsetHeight;

    const below = height <= spaceBelow || (height > spaceAbove && spaceBelow >= spaceAbove);
    const room = Math.max(120, below ? spaceBelow : spaceAbove);

    //  Passt er auf keiner Seite, scrollt er in sich, statt aus dem Bild zu laufen.
    if (height > room) {
      box.style.maxHeight = room + "px";
      box.style.overflowY = "auto";
    }

    box.style.left = left + window.scrollX + "px";
    box.style.top = (below ? rect.bottom + 8 : rect.top - 8 - Math.min(height, room)) + window.scrollY + "px";

    const onDown = (event) => {
      if (!box.contains(event.target) && !anchor.contains(event.target)) closePopover();
    };
    const onKey = (event) => { if (event.key === "Escape") closePopover(); };

    //  Erst im naechsten Takt horchen, sonst schliesst der Klick, der ihn
    //  geoeffnet hat, ihn gleich wieder.
    setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey);
    }, 0);

    //  Solange der Kasten offen ist, schweigt der Tooltip des Knopfes: er
    //  stuende sonst als Zettel ueber dem Kasten, den er erklaert.
    anchor.classList.add("tip-off");
    anchor.setAttribute("aria-expanded", "true");

    openPopover = () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      anchor.classList.remove("tip-off");
      anchor.setAttribute("aria-expanded", "false");
      box.remove();
    };

    return box;
  }

  function closePopover() {
    if (openPopover) {
      const close = openPopover;
      openPopover = null;
      close();
    }
  }

  // ── Herz und Stern ───────────────────────────────────────────────────
  //  Zwei Handgriffe an einem fremden Clip, und beide sind ein Klick auf ein
  //  Zeichen: das Herz sagt "gut", der Stern legt ihn in eine Sammlung. Sie
  //  stehen ueberall gleich - auf der Karte im Katalog, auf dem Profil, in
  //  einer Sammlung und unter der grossen Vorschau.

  const signedIn = () => document.body.dataset.signedIn === "true";

  /** Der Hinweis fuer alles, was ein Konto braucht - statt eines toten Knopfes. */
  function signInHint(anchor, sentence) {
    popover(anchor, el("div", { class: "popover-note" },
      el("p", {}, sentence),
      signInButton("Sign in", true)));
  }

  /**
   * Das Herz. Setzt oder nimmt zurueck und traegt die Zahl selbst - eine Zahl,
   * die man anfassen kann, gehoert in den Knopf und nicht daneben.
   */
  function likeButton(item, onError = toastError) {
    let liked = !!item.likedByMe;
    let count = item.likes || 0;
    let pending = false;

    const show = () => {
      setIconState(button, "heart", liked, count || null);
      button.dataset.tip = liked ? "Remove your like" : "Like this clip";
      button.setAttribute("aria-label", button.dataset.tip);
      button.setAttribute("aria-pressed", String(liked));
    };

    const button = iconButton({
      name: "heart",
      tip: liked ? "Remove your like" : "Like this clip",
      count: count || null,
      on: liked,
      className: "like",
      //  SOFORT UMSCHALTEN, DANN FRAGEN. Vorher stand der Knopf gesperrt, bis
      //  der Server antwortete - ein Herz, das eine Viertelsekunde ueberlegt,
      //  fuehlt sich kaputt an. Schlaegt es fehl, springt es zurueck und sagt
      //  warum; sonst gilt die Zahl des Servers.
      onClick: async () => {
        if (!signedIn()) return signInHint(button, "Sign in to like a clip.");
        if (pending) return;

        const before = { liked, count };
        liked = !liked;
        count = Math.max(0, count + (liked ? 1 : -1));
        show();
        if (liked) pulse(button);

        pending = true;
        try {
          await ensureCsrf();
          const result = await api("POST", "/api/v1/packages/" + encodeURIComponent(item.slug) + "/like",
            { liked });
          count = result.likes;
          show();
        } catch (e) {
          ({ liked, count } = before);
          show();
          if (onError) onError(e);
        } finally {
          pending = false;
        }
      },
    });
    button.setAttribute("aria-pressed", String(liked));

    return button;
  }

  /**
   * Die Klasse, an der die Bewegung haengt, einmal neu setzen - auch wenn sie
   * noch vom letzten Mal dransteht. Was sich bewegt, steht in app.css; ohne
   * Stil passiert hier nichts.
   */
  function pulse(node) {
    node.classList.remove("pulse");
    void node.offsetWidth;
    node.classList.add("pulse");
  }

  /**
   * Der Stern: in eine Sammlung legen.
   *
   * Ein Klick oeffnet die Auswahl - die eigenen Sammlungen, jede mit der
   * Angabe, ob dieser Clip schon drin liegt, und darunter der Weg zu einer
   * neuen. Der Stern steht gefuellt, sobald er in irgendeiner liegt; die Zahl
   * daneben zaehlt PERSONEN, nicht Sammlungen.
   */
  function saveButton(item, onError) {
    let saved = !!item.savedByMe;
    let count = item.saves || 0;

    const button = iconButton({
      name: "star",
      tip: saved ? "In one of your collections" : "Save to a collection",
      count: count || null,
      on: saved,
      className: "save",
      onClick: () => {
        if (!signedIn()) return signInHint(button, "Sign in to collect clips.");

        collectionPicker(button, item.slug, saved, (nowSaved) => {
          if (nowSaved === saved) return;
          count = Math.max(0, count + (nowSaved ? 1 : -1));
          saved = nowSaved;
          setIconState(button, "star", saved, count || null);
          if (saved) pulse(button);
          button.dataset.tip = saved ? "In one of your collections" : "Save to a collection";
          button.setAttribute("aria-label", button.dataset.tip);
        }, onError || toastError);
      },
    });
    //  Der Stern schaltet nicht, er oeffnet eine Auswahl - das sagt er dem
    //  Vorleser, statt sich als Schalter auszugeben.
    button.setAttribute("aria-haspopup", "dialog");

    return button;
  }

  /**
   * Die Auswahl unter dem Stern.
   *
   * Suchfeld, Liste, und ganz unten der Weg zu einer neuen Sammlung. Jede
   * Zeile ist ein Schalter: Klick legt hinein, noch ein Klick nimmt wieder
   * heraus. Kein Speichern-Knopf - die Zeile IST die Handlung.
   */
  async function collectionPicker(anchor, slug, savedNow, onChange, onError) {
    const list = el("div", { class: "picker-list" }, skeletonRows(3));
    const search = el("input", { type: "search", placeholder: "Find a collection", "aria-label": "Find a collection" });

    const create = el("button", { class: "picker-new", type: "button" },
      icon("plus"), el("span", {}, "Add to a new collection"));

    const box = popover(anchor, el("div", { class: "picker" },
      el("div", { class: "picker-search" }, icon("search"), search),
      list,
      create));

    const report = (error) => {
      list.replaceChildren(el("p", { class: "faint small" }, error.message));
      if (onError) onError(error);
    };

    let rows = [];
    const anySaved = () => rows.some((row) => row.contains);

    const draw = () => {
      const term = search.value.trim().toLowerCase();
      const shown = rows.filter((row) => !term || row.title.toLowerCase().includes(term));

      if (!rows.length) {
        list.replaceChildren(el("p", { class: "faint small" }, "No collections yet - make the first one."));
        return;
      }
      if (!shown.length) {
        list.replaceChildren(el("p", { class: "faint small" }, "Nothing matches that."));
        return;
      }

      list.replaceChildren(...shown.map((row) => {
        const entry = el("button", { class: "picker-row" + (row.contains ? " on" : ""), type: "button" },
          icon("star", row.contains),
          el("span", { class: "picker-title" }, row.title),
          el("span", { class: "faint small" }, String(row.items)));

        entry.addEventListener("click", async () => {
          entry.disabled = true;
          try {
            await ensureCsrf();
            const path = "/api/v1/collections/" + encodeURIComponent(row.slug) + "/items";
            const result = row.contains
              ? await api("DELETE", path + "/" + encodeURIComponent(slug))
              : await api("POST", path, { slug });

            row.contains = !row.contains;
            row.items = result.items;
            draw();
            onChange(anySaved());
          } catch (e) {
            report(e);
          } finally {
            entry.disabled = false;
          }
        });

        return entry;
      }));
    };

    search.addEventListener("input", draw);

    create.addEventListener("click", async () => {
      const made = await collectionDialog();
      if (!made) return;

      try {
        await ensureCsrf();
        const result = await api("POST", "/api/v1/collections/" + encodeURIComponent(made.slug) + "/items", { slug });
        rows.unshift({ slug: made.slug, title: made.title, items: result.items, contains: true });
        draw();
        onChange(true);
      } catch (e) {
        report(e);
      }
    });

    try {
      rows = await api("GET", "/api/v1/me/collections?contains=" + encodeURIComponent(slug));
      //  Der Kasten steht schon - die Liste macht ihn hoeher, und er soll
      //  danach immer noch unter seinem Knopf haengen.
      draw();
      if (box.isConnected && savedNow !== anySaved()) onChange(anySaved());
    } catch (e) {
      report(e);
    }
  }

  /**
   * Der Dialog fuer eine neue Sammlung: Name, Beschreibung, Sichtbarkeit.
   *
   * Ein eigener Kasten statt eines Feldes im Popover, weil hier drei Angaben
   * zusammenkommen und eine davon eine Entscheidung ist ("sieht das jemand?").
   */
  function collectionDialog(existing) {
    return new Promise((resolve) => {
      const name = el("input", { type: "text", name: "title", maxlength: "60", required: true,
        placeholder: "Attack animations", value: existing ? existing.title : "" });

      const description = el("textarea", { name: "description", maxlength: "500", rows: "4",
        placeholder: "What belongs in here?" }, existing ? existing.description : "");

      const counter = el("span", { class: "faint small counter" }, (description.value.length) + "/500");
      description.addEventListener("input", () => { counter.textContent = description.value.length + "/500"; });

      const publicChoice = el("input", { type: "radio", name: "visibility", value: "PUBLIC",
        checked: !existing || existing.visibility !== "UNLISTED" });
      const unlistedChoice = el("input", { type: "radio", name: "visibility", value: "UNLISTED",
        checked: existing ? existing.visibility === "UNLISTED" : false });

      const error = el("div", {});

      const form = el("form", { method: "dialog" },
        el("h2", {}, existing ? "Edit collection" : "New collection"),
        el("label", { class: "field" }, el("span", {}, "Name"), name),
        el("label", { class: "field" },
          el("span", {}, "Description ", el("span", { class: "faint small" }, "optional"), counter),
          description),
        el("fieldset", { class: "choices" },
          el("legend", {}, "Who can see it"),
          el("label", {}, publicChoice,
            el("span", {}, el("strong", {}, "Public"), " - on your profile and in the collection list")),
          el("label", {}, unlistedChoice,
            el("span", {}, el("strong", {}, "Unlisted"), " - only for people with the link"))),
        error,
        el("div", { class: "dialog-actions" },
          el("button", { value: "cancel", type: "button", class: "ghost" }, "Cancel"),
          el("button", { value: "save", class: "primary" }, existing ? "Save" : "Create")));

      const dialog = el("dialog", { class: "sheet" }, form);
      document.body.append(dialog);

      //  Aufraeumen haengt NICHT am `close`-Ereignis des Dialogs. Das ist zwar
      //  der vorgesehene Weg, aber er ist von der Browserfassung abhaengig -
      //  in der eingebauten Vorschau dieses Rechners feuert es weder beim
      //  Absenden eines `method="dialog"`-Formulars noch bei `close()`, und
      //  dann bliebe ein unsichtbarer Dialog im Dokument stehen. Hier schliesst,
      //  entfernt und antwortet EINE Stelle.
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        dialog.close();
        dialog.remove();
        resolve(result);
      };

      form.querySelector('button[value="cancel"]').addEventListener("click", (event) => {
        event.preventDefault();
        finish(null);
      });

      //  Escape schliesst den Dialog am Browser vorbei - auch dann soll der
      //  Aufrufer eine Antwort bekommen.
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(null);
      });

      let busy = false;
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;

        const payload = {
          title: name.value,
          description: description.value,
          visibility: unlistedChoice.checked ? "UNLISTED" : "PUBLIC",
        };

        busy = true;
        try {
          await ensureCsrf();
          const saved = existing
            ? await api("PATCH", "/api/v1/collections/" + encodeURIComponent(existing.slug), payload)
            : await api("POST", "/api/v1/collections", payload);
          finish(saved);
        } catch (e) {
          notice(error, e.message, "error");
        } finally {
          busy = false;
        }
      });

      dialog.showModal();
      name.focus();
    });
  }

  const WEEK = 7 * 24 * 60 * 60 * 1000;

  /**
   * Die Clip-Karte.
   *
   * NULLEN WERDEN WEGGELASSEN. Vorher stand auf jeder Karte "used 0 times · 0 ♥".
   * Ein junger Katalog besteht fast nur aus solchen Karten, und eine Reihe aus
   * Nullen liest sich als "hier benutzt niemand etwas" - dabei sagt sie bloss
   * "dieser Clip ist neu". Was null ist, steht nicht da; was zaehlt, faellt
   * dann auf.
   *
   * DIE DAUER LIEGT AUF DER VORSCHAU, wie die Laufzeit auf einem Video. Sie
   * gehoert zum Bild ("wie lang ist diese Bewegung"), nicht zur Zeile mit
   * Autor und Beliebtheit.
   *
   * DER KNOPF "View clip" IST WEG. Die ganze Karte war schon der Link; der
   * Knopf war ein zweiter Weg zum selben Ziel und hat auf jeder Karte 50 px
   * gekostet.
   */
  function clipCard(item, observer, options = {}) {
    const canvas = el("canvas", {
      "data-slug": item.slug, "data-rig": item.rig || "humanoid", width: 560, height: 420,
    });
    if (item.hasPreview && observer) {
      //  Gleich unsichtbar, bis das erste Bild steht (cardPreview setzt es
      //  sonst erst, wenn der Beobachter feuert): vorher stand die neue
      //  Leinwand einen Augenblick als dunkler Verlauf ueber dem grauen
      //  Platzhalter - die Wand flackerte zweimal, bevor die Figur kam.
      canvas.classList.add("fade-in");
      syncSheen();
      observer.observe(canvas);
      canvas.__observer = observer;
    }

    const fresh = Date.now() - new Date(item.createdAt).getTime() < WEEK;

    //  Der Autor ist ein Weg, kein Etikett: "mehr von dieser Person" ist die
    //  zweite Frage nach "was ist das". Seit es Profile gibt, fuehrt er
    //  dorthin statt in eine gefilterte Liste - ein Profil beantwortet
    //  dieselbe Frage und dazu die naechste ("wer ist das?").
    const author = el("a", {
      class: "card-author",
      href: profileHref(item),
      "data-tip": item.authorHandle ? "Profile of " + item.author : "All clips by " + item.author,
    }, item.author);

    //  Die zwei Handgriffe liegen auf der KARTE, nicht erst auf der Clip-Seite:
    //  wer durch einen Katalog scrollt, sammelt im Vorbeigehen. Beides sind
    //  Zeichen mit ihrer Zahl - der Text daneben ("used 3×") ist der einzige
    //  Rest, der wirklich nur Auskunft ist.
    const actions = el("div", { class: "card-actions" },
      likeButton(item), saveButton(item));

    //  ZWEI ZIELE AUF EINER KARTE, und HTML erlaubt keinen Link im Link.
    //  Der erste Entwurf loeste das mit einem Klick-Handler auf einem <span> -
    //  der mit der Maus funktioniert und mit der Tastatur nicht: kein Fokus,
    //  kein Enter, fuer einen Screenreader gar kein Ziel.
    //
    //  Also andersherum: die Karte ist ein <article>, der TITEL ist der Link,
    //  und sein `::after` deckt die ganze Karte ab. Damit bleibt die ganze
    //  Flaeche anklickbar, und der Autor daneben ist ein gewoehnlicher Link,
    //  der ueber dieser Flaeche liegt. Beide sind anfassbar, ertastbar und
    //  vorlesbar.
    //  Liegt der Clip in einem Pack, sagt es die Karte - und fuehrt hin. Das
    //  zaehlt dort, wo Clips aus Packs einzeln stehen: in der Suche. Auf der
    //  Seite des Packs selbst waere es dieselbe Auskunft zum zweiten Mal.
    const pack = item.pack && !options.inPack
      ? el("a", {
          class: "card-pack",
          href: paths.pack(item.pack.slug),
          "data-tip": "Part of the pack “" + item.pack.title + "”",
        }, icon("pack"), el("span", {}, item.pack.title))
      : null;

    return el("article", { class: "card" },
      el("div", { class: "card-stage" },
        item.hasPreview ? canvas : el("div", { class: "viewer-empty" }, "No preview"),
        fresh ? el("span", { class: "card-flag" }, "New") : null,
        pack,
        el("span", { class: "card-duration" }, formatDuration(item.durationSeconds))),
      el("div", { class: "card-body" },
        el("a", {
          class: "card-title",
          href: paths.clip(item.slug),
          title: item.title,
        }, item.title),
        el("div", { class: "card-meta" }, author, actions)));
  }

  /** Wohin der Name eines Erstellers fuehrt - Profil, sonst der alte Filter. */
  /**
   * Das Bild einer Person, oder ihr Anfangsbuchstabe im Kreis. Scheitert das
   * Bild (geloeschtes Konto, Discord gerade nicht erreichbar), steht danach
   * der Buchstabe da - nie ein zerbrochenes Bild.
   */
  function avatar(name, url, className = "avatar") {
    const initial = ((name || "?")[0] || "?").toUpperCase();
    if (!url) return el("span", { class: className, "aria-hidden": "true" }, initial);
    const image = el("img", { class: className, src: url, alt: "", loading: "lazy", "data-initial": initial });
    image.addEventListener("error", () => image.replaceWith(el("span", { class: className }, initial)), { once: true });
    return image;
  }

  //  Ein Tooltip am Rand haengt nach innen (app.css, `data-tip-edge`).
  //  Gemessen wird beim Hinzeigen, nicht beim Bauen: wo ein Knopf steht,
  //  entscheidet das Layout, und das aendert sich mit der Fensterbreite.
  //
  //  DER RAND IST NICHT NUR DAS FENSTER. Die Karte hat `overflow: hidden`
  //  (runde Ecken, Vorschau), und der Stern ganz rechts auf ihr schnitt
  //  "Save to a collection" an ihrer Kante ab, mitten im Fenster. Deshalb
  //  zaehlt der engste Vorfahr, der abschneidet, und dazu die echte Breite
  //  des Zettels statt einer geschaetzten.
  const tipBounds = (node) => {
    let left = 0;
    let right = document.documentElement.clientWidth;
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowX === "visible") continue;
      const box = parent.getBoundingClientRect();
      left = Math.max(left, box.left + parent.clientLeft);
      right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth);
    }
    return { left, right };
  };

  const alignTip = (event) => {
    const target = event.target.closest && event.target.closest("[data-tip]");
    if (!target) return;
    const rect = target.getBoundingClientRect();
    //  ::after faellt nicht unter `* { box-sizing: border-box }`: seine
    //  Breite ist nur der Text, Polster und Rahmen kommen dazu.
    const tip = getComputedStyle(target, "::after");
    const width = parseFloat(tip.width) + parseFloat(tip.paddingLeft) + parseFloat(tip.paddingRight)
      + parseFloat(tip.borderLeftWidth) + parseFloat(tip.borderRightWidth);
    const half = (Number.isFinite(width) ? width : 240) / 2 + 4;
    const middle = rect.left + rect.width / 2;
    const bounds = tipBounds(target);
    const edge = middle + half > bounds.right ? "end" : middle - half < bounds.left ? "start" : null;
    if (edge) target.setAttribute("data-tip-edge", edge);
    else target.removeAttribute("data-tip-edge");
  };
  document.addEventListener("mouseover", alignTip);
  document.addEventListener("focusin", alignTip);

  //  Dasselbe fuer Bilder, die schon im ausgelieferten HTML stehen (Kopf).
  document.querySelectorAll("img.avatar[data-initial]").forEach((image) => {
    const fallBack = () => image.replaceWith(el("span", { class: "avatar" }, image.dataset.initial));
    if (image.complete && image.naturalWidth === 0) fallBack();
    else image.addEventListener("error", fallBack, { once: true });
  });

  function profileHref(item) {
    return item.authorHandle
      ? paths.profile(item.authorHandle)
      : "/?author=" + encodeURIComponent(item.author);
  }

  /**
   * Die Sammlungskarte.
   *
   * Sie zeigt, was in der Sammlung steht, nicht was ueber sie geschrieben
   * wurde: der erste Clip laeuft als Deckel, wie auf einer Clip-Karte. Eine
   * Sammlung ohne Bewegung darauf waere eine Zeile mit Rahmen.
   */
  function collectionCard(item, observer) {
    const cover = item.cover
      ? el("canvas", {
        "data-slug": item.cover.slug, "data-rig": item.cover.rig || "humanoid", width: 560, height: 420,
      })
      : el("div", { class: "viewer-empty" }, "Empty");

    if (item.cover && observer) {
      cover.classList.add("fade-in");  // wie bei clipCard: kein dunkler Augenblick
      syncSheen();
      observer.observe(cover);
    }

    const author = item.ownerHandle
      ? el("a", { class: "card-author", href: paths.profile(item.ownerHandle),
          "data-tip": "Profile of " + item.owner }, item.owner)
      : el("span", { class: "card-author" }, item.owner);

    return el("article", { class: "card collection-card" },
      el("div", { class: "card-stage" },
        cover,
        item.visibility === "UNLISTED"
          ? el("span", { class: "card-flag", "data-tip": "Only people with the link can see it" }, "Unlisted")
          : null,
        el("span", { class: "card-duration" },
          item.items === 1 ? "1 clip" : item.items + " clips")),
      el("div", { class: "card-body" },
        el("a", {
          class: "card-title",
          href: paths.collection(item.slug),
          title: item.title,
        }, item.title),
        el("div", { class: "card-meta" }, author)));
  }

  /**
   * Die Pack-Karte.
   *
   * Eine Clip-Karte mit einem Stapel dahinter (app.css, `.pack-card`): der
   * erste Clip laeuft als Deckel, und die Zahl sagt, wie viele darunter
   * liegen. Wer ueber die Wand scrollt, sieht, was ein Satz ist, ohne ein Wort
   * zu lesen - wie bei Mixamo.
   *
   * Kein Herz und kein Stern: beides gehoert dem einzelnen Clip, und auf der
   * Seite des Packs steht jeder mit seinen eigenen.
   */
  function packCard(item, observer) {
    const cover = item.cover
      ? el("canvas", {
        "data-slug": item.cover.slug, "data-rig": item.cover.rig || "humanoid", width: 560, height: 420,
      })
      : el("div", { class: "viewer-empty" }, "No preview");
    if (item.cover && observer) {
      cover.classList.add("fade-in");  // wie bei clipCard: kein dunkler Augenblick
      syncSheen();
      observer.observe(cover);
      cover.__observer = observer;
    }

    const fresh = Date.now() - new Date(item.createdAt).getTime() < WEEK;

    const author = el("a", {
      class: "card-author",
      href: profileHref(item),
      "data-tip": item.authorHandle ? "Profile of " + item.author : "All clips by " + item.author,
    }, item.author);

    return el("article", { class: "card pack-card" },
      el("div", { class: "card-stage" },
        cover,
        fresh ? el("span", { class: "card-flag" }, "New") : null,
        el("span", { class: "card-duration card-count" },
          icon("pack"), item.clips === 1 ? "1 clip" : item.clips + " clips")),
      el("div", { class: "card-body" },
        el("a", {
          class: "card-title",
          href: paths.pack(item.slug),
          title: item.title,
        }, item.title),
        el("div", { class: "card-meta" }, author)));
  }

  /**
   * Die Clips, die in einen Pack duerfen: die eigenen - oder, fuer einen
   * Admin, die der Starter-Clips. Einer, der schon in einem Pack liegt oder
   * privat ist, kommt trotzdem mit: [packDialog] zeigt ihn ausgegraut, mit
   * Grund. Fehlte er still, sah eine Liste voller privater Clips aus, als
   * haette man keine. Nach Titel sortiert, damit man in einer langen Liste
   * etwas findet.
   */
  async function packCandidates(starter = false) {
    let clips;
    if (starter) {
      clips = [];
      for (let page = 0; page < 20; page++) {
        const result = await api("GET", "/api/v1/users/starter-clips/packages?size=50&page=" + page);
        clips.push(...result.items);
        if (!result.items.length || clips.length >= result.total) break;
      }
    } else {
      clips = (await api("GET", "/api/v1/me/packages"))
        .filter((clip) => clip.status === "PUBLISHED" && clip.rig === "humanoid");
    }
    return clips.sort((a, b) => a.title.localeCompare(b.title));
  }

  /**
   * Die Stapel-Karte einer Bewegung (seit 2026-12-07).
   *
   * Dieselbe Bewegung von mehreren Leuten, oder in mehreren Fassungen, ist
   * EINE Karte auf der Wand - sonst wuechse die Wand mit jedem "Stop" um eine
   * Karte, und die fuenf Fassungen stuenden nach Datum verstreut. Der Deckel
   * ist die meistbenutzte, der Klick legt alle nebeneinander.
   *
   * Sie sieht aus wie ein Pack (derselbe Stapel hinter dem Bild) und sagt
   * ueber die Zahl, was sie ist: "3 variants" mit Lagen statt "3 clips" mit
   * Blaettern. Kein Herz und kein Stern, wie beim Pack - beides gehoert der
   * einzelnen Fassung.
   */
  function motionCard(item, observer) {
    const face = item.cover;
    const cover = face.hasPreview
      ? el("canvas", { "data-slug": face.slug, "data-rig": face.rig || "humanoid", width: 560, height: 420 })
      : el("div", { class: "viewer-empty" }, "No preview");
    if (face.hasPreview && observer) {
      cover.classList.add("fade-in");  // wie bei clipCard: kein dunkler Augenblick
      syncSheen();
      observer.observe(cover);
      cover.__observer = observer;
    }

    const fresh = Date.now() - new Date(item.createdAt).getTime() < WEEK;

    //  Von EINER Person: ihr Name, wie auf jeder Karte. Von mehreren: die Zahl -
    //  der Name des Deckels allein saehe aus, als gehoere ihr der Stapel.
    const who = item.creators === 1
      ? el("a", {
          class: "card-author",
          href: profileHref(face),
          "data-tip": face.authorHandle ? "Profile of " + face.author : "All clips by " + face.author,
        }, face.author)
      : el("span", { class: "card-author" }, item.creators + " creators");

    return el("article", { class: "card pack-card motion-card" },
      el("div", { class: "card-stage" },
        cover,
        fresh ? el("span", { class: "card-flag" }, "New") : null,
        el("span", { class: "card-duration card-count" }, icon("layers"), item.clips + " variants")),
      el("div", { class: "card-body" },
        el("a", {
          class: "card-title",
          href: paths.motion(item.kind, item.key),
          title: item.title,
        }, item.title),
        el("div", { class: "card-meta" }, who)));
  }

  /** Eine Karte fuer einen Platz der Katalogwand (`/api/v1/catalog`). */
  function entryCard(entry, observer) {
    if (entry.kind === "pack") return packCard(entry.pack, observer);
    if (entry.kind === "motion") return motionCard(entry.motion, observer);
    return clipCard(entry.clip, observer);
  }

  /**
   * Der Dialog fuer einen Pack: Name, Beschreibung - und beim Anlegen die
   * Clips, die hineinsollen.
   *
   * @param pack       ein bestehender Pack: ohne `candidates` aendert der
   *                   Dialog Name und Beschreibung, mit ihnen fuegt er nur
   *                   Clips hinzu.
   * @param candidates Clips zur Auswahl ({slug, title, pack, license}). Einer,
   *                   der schon in einem ANDEREN Pack liegt, steht ausgegraut
   *                   da, mit dessen Namen - so sieht man, warum er nicht geht.
   *                   Ebenso ein privater: ein Pack steht auf der Wand.
   * @param preselect  Slugs, die schon angehakt sind - der Clip, von dessen
   *                   Seite aus der Pack entsteht. Sie stehen oben.
   * @param starter    ein Admin legt einen Pack der Starter-Clips an.
   * Antwort: der gespeicherte Pack, oder null.
   */
  function packDialog({ pack = null, candidates = null, preselect = [], starter = false } = {}) {
    if (candidates && preselect.length) {
      candidates = [...candidates].sort((a, b) => preselect.includes(b.slug) - preselect.includes(a.slug));
    }
    return new Promise((resolve) => {
      const name = el("input", { type: "text", name: "title", maxlength: "80", required: true,
        placeholder: "Longbow Locomotion", value: pack ? pack.title : "" });

      const description = el("textarea", { name: "description", maxlength: "2000", rows: "3",
        placeholder: "What is in it, and what is it for?" }, pack ? pack.description : "");

      const counter = el("span", { class: "faint small counter" }, description.value.length + "/2000");
      description.addEventListener("input", () => { counter.textContent = description.value.length + "/2000"; });

      //  Die Auswahl. Beim Anlegen muss etwas angehakt sein, beim Ergaenzen
      //  nicht - dann aendert der Dialog nur Name und Beschreibung.
      const boxes = [];
      const list = candidates ? el("div", { class: "pick-list" }, ...candidates.map((clip) => {
        const elsewhere = clip.pack && (!pack || clip.pack.slug !== pack.slug);
        //  Der Server lehnt ihn ab ("private-clip") - besser, man sieht es
        //  vorher, als nach dem Klick auf "Create pack".
        const hidden = !elsewhere && clip.license && clip.license !== "CC0-1.0";
        const blocked = elsewhere || hidden;
        const box = el("input", { type: "checkbox", value: clip.slug, disabled: blocked || null,
          checked: !blocked && preselect.includes(clip.slug) });
        if (!blocked) boxes.push(box);
        return el("label", { class: "pick" + (blocked ? " taken" : "") }, box,
          el("span", { class: "pick-title" }, clip.title),
          elsewhere ? el("span", { class: "faint small" }, "in “" + clip.pack.title + "”")
            : hidden ? el("span", { class: "faint small" }, "private") : null);
      })) : null;
      //  Warum "private" nicht geht, einmal unter der Liste - ein Tooltip am
      //  Eintrag schnitte die scrollende Liste ab.
      const privateNote = candidates && candidates.some((clip) => !(clip.pack && (!pack || clip.pack.slug !== pack.slug))
        && clip.license && clip.license !== "CC0-1.0")
        ? el("p", { class: "faint small pick-note" }, "Private clips stay out: a pack is public.")
        : null;

      const picked = el("span", { class: "faint small" });
      //  Ein Satz aus einer Quelle ist oft ALLES, was man hat - achtzehn
      //  Haken einzeln setzen ist dann Fleissarbeit.
      const all = el("button", { type: "button", class: "link-button pick-all" }, "Select all");
      const countPicked = () => {
        const n = boxes.filter((box) => box.checked).length;
        picked.textContent = n === 1 ? "1 picked" : n + " picked";
        all.textContent = boxes.length && n === boxes.length ? "Select none" : "Select all";
        all.hidden = boxes.length < 2;
      };
      boxes.forEach((box) => box.addEventListener("change", countPicked));
      all.addEventListener("click", () => {
        const on = boxes.some((box) => !box.checked);
        boxes.forEach((box) => { box.checked = on; });
        countPicked();
      });
      countPicked();

      //  Hinzufuegen ist nur Hinzufuegen: Name und Beschreibung stehen dann
      //  nicht noch einmal da - dafuer gibt es "Edit".
      const adding = Boolean(pack && candidates);
      const error = el("div", {});
      const heading = adding ? "Add clips" : pack ? "Edit pack" : (starter ? "New starter pack" : "New pack");

      const form = el("form", { method: "dialog" },
        el("h2", {}, heading),
        adding ? null : el("label", { class: "field" }, el("span", {}, "Name"), name),
        adding ? null : el("label", { class: "field" },
          el("span", {}, "Description ", el("span", { class: "faint small" }, "optional"), counter),
          description),
        list ? el("div", { class: "field" },
          el("span", { class: "pick-head" }, el("span", {}, adding ? "Clips to add " : "Clips ", picked), all),
          candidates.length ? list
            : el("p", { class: "muted" }, adding
              ? "All your public clips are in a pack already."
              : "No clips to choose from. Share some first."),
          privateNote) : null,
        error,
        el("div", { class: "dialog-actions" },
          el("button", { value: "cancel", type: "button", class: "ghost" }, "Cancel"),
          el("button", { value: "save", class: "primary" }, adding ? "Add" : pack ? "Save" : "Create pack")));

      const dialog = el("dialog", { class: "sheet" }, form);
      document.body.append(dialog);

      //  Aufgeraeumt wird an EINER Stelle - Begruendung bei [collectionDialog].
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        dialog.close();
        dialog.remove();
        resolve(result);
      };

      form.querySelector('button[value="cancel"]').addEventListener("click", (event) => {
        event.preventDefault();
        finish(null);
      });
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(null);
      });

      let busy = false;
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;

        const clips = boxes.filter((box) => box.checked).map((box) => box.value);
        if (!pack && clips.length < 2) {
          notice(error, "Pick at least two clips. A pack of one is just a clip.", "error");
          return;
        }
        if (adding && !clips.length) {
          notice(error, "Pick the clips to add.", "error");
          return;
        }

        busy = true;
        try {
          await ensureCsrf();
          let saved;
          if (adding) {
            saved = await api("POST", "/api/v1/packs/" + encodeURIComponent(pack.slug) + "/clips", { clips });
          } else if (pack) {
            saved = await api("PATCH", "/api/v1/packs/" + encodeURIComponent(pack.slug),
              { title: name.value, description: description.value });
          } else {
            saved = await api("POST", "/api/v1/packs",
              { title: name.value, description: description.value, clips, starter });
          }
          finish(saved);
        } catch (e) {
          notice(error, e.message, "error");
        } finally {
          busy = false;
        }
      });

      dialog.showModal();
      (adding ? boxes[0] || form.querySelector("button.primary") : name).focus();
    });
  }

  //  HIER STAND `lookPicker`: Figur und Look eines Clips waehlen, beim
  //  Hochladen und im Bearbeiten-Dialog. Seit 2026-11-21 waehlt jeder seine
  //  eigene Standardfigur auf der Characters-Seite (figures.js), und ein Clip
  //  traegt keinen Look mehr, den alle sehen.

  /**
   * "/" springt in die Suche - das Kuerzel, das jeder Katalog hat.
   *
   * Nicht, waehrend schon getippt wird: sonst kann in keinem Textfeld der
   * Seite ein Schraegstrich stehen, und der Kommentar unter einer Animation ist
   * genau die Stelle, an der jemand "hoch/runter" schreiben will.
   */
  function bindSearchShortcut() {
    const field = document.getElementById("site-search");
    if (!field) return;

    field.value = param("q") || "";

    document.addEventListener("keydown", (event) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const active = document.activeElement;
      if (active && (active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName))) return;
      event.preventDefault();
      field.focus();
      field.select();
    });
  }

  // ── Nachrichten ──────────────────────────────────────────────────────

  //  Das Zeichen einer Nachricht ohne Absender (Meilenstein, Moderation, und
  //  alles von vor Schema 14 - das traegt keine Art und bekommt die Glocke).
  //  Mit Absender steht dessen Bild davor, ohne Bild sein Buchstabe.
  const KIND_ICONS = {
    follow: "follow", like: "heart", collected: "star", comment: "comment", reply: "comment",
    "new-clip": "share", "new-pack": "pack", milestone: "award",
  };

  function profileLink(handle) {
    return paths.profile(handle);
  }

  /**
   * Eine Nachricht als Zeile - im Kasten unter der Glocke und auf der
   * Kontoseite dieselbe.
   *
   * Der Name des Absenders ist ein Link auf sein Profil (Befund: "wenn mir
   * jemand folgt, kann ich nicht auf seinen Namen klicken"). Die ganze Zeile
   * fuehrt zum Ziel der Nachricht - dem Clip, der Sammlung, oder, wenn sie
   * keins hat (ein neuer Follower), zu dem, der sie ausgeloest hat.
   */
  function notificationRow(n) {
    const actor = n.actor;
    const actorHref = actor && actor.handle ? profileLink(actor.handle) : null;
    const target = n.link || actorHref;

    const lead = actor
      ? avatar(actor.displayName, actor.avatarUrl)
      : el("span", { class: "notification-kind", "aria-hidden": "true" }, icon(KIND_ICONS[n.kind] || "bell"));

    //  Ohne Absender traegt der Satz selbst den Link zum Ziel; mit Absender
    //  der Rest des Satzes hinter dem Namen. Beides mit `notification-target`,
    //  dessen `::after` die ganze Zeile klickbar macht.
    const rest = actor ? " " + n.text : n.message;
    const sentence = target
      ? el("a", { class: "notification-target", href: target }, rest)
      : rest;

    return el("div", { class: "notification" + (n.read ? "" : " unread") },
      lead,
      el("div", { class: "notification-body" },
        el("p", {},
          actor
            ? (actorHref
                ? el("a", { class: "notification-actor", href: actorHref }, actor.displayName)
                : el("strong", { class: "notification-actor" }, actor.displayName))
            : null,
          sentence),
        el("time", { datetime: n.createdAt, title: new Date(n.createdAt).toLocaleString() }, formatRelative(n.createdAt))));
  }

  // ── Kopfleiste: Glocke und Kontomenue ────────────────────────────────

  /**
   * Ein Knopf im Kopf mit einem Kasten darunter. Hoechstens einer ist offen;
   * ein Klick daneben oder Escape schliesst ihn.
   *
   * Die Knoepfe sind Links (Glocke -> Kontoseite, Name -> Profil), damit sie
   * ohne Skript etwas tun - und damit Strg-Klick oder die mittlere Taste
   * weiter einen neuen Tab oeffnen. Nur der einfache Klick oeffnet den Kasten.
   */
  let openDrop = null;

  function headerDrop(button, panel, onOpen) {
    if (!button || !panel) return;

    const close = () => {
      panel.hidden = true;
      button.setAttribute("aria-expanded", "false");
      if (openDrop === close) openDrop = null;
    };

    button.addEventListener("click", (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!panel.hidden) return close();

      if (openDrop) openDrop();
      closePopover();
      panel.hidden = false;
      button.setAttribute("aria-expanded", "true");
      openDrop = close;
      if (onOpen) onOpen(panel);
    });

    document.addEventListener("mousedown", (event) => {
      if (panel.hidden || panel.contains(event.target) || button.contains(event.target)) return;
      close();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || panel.hidden) return;
      close();
      button.focus();
    });
  }

  /**
   * Der Kasten unter der Glocke: die neuesten Nachrichten, holt sie bei
   * JEDEM Oeffnen neu. Holen heisst gelesen (`Notifier.inbox`) - also geht
   * die Zahl an der Glocke weg, sobald die Liste da ist.
   */
  async function fillNotifications(panel) {
    const scroll = el("div", { class: "notifications-scroll" }, skeletonRows(3));
    panel.replaceChildren(
      el("div", { class: "notifications-head" },
        el("strong", {}, "Notifications"),
        el("a", { href: "/account#notifications" }, "See all")),
      scroll);

    try {
      const list = await api("GET", "/api/v1/me/notifications");
      document.querySelector("#bell-button .bell-count")?.remove();
      document.getElementById("bell-button")?.setAttribute("aria-label", "Notifications");

      scroll.replaceChildren(list.length === 0
        ? el("p", { class: "notifications-empty" },
            "Nothing yet. When someone follows you, likes, collects or comments on your clips, it shows up here.")
        : el("div", { class: "notification-list" }, ...list.slice(0, 12).map(notificationRow)));
    } catch (e) {
      scroll.replaceChildren(el("p", { class: "notifications-empty" }, e.message));
    }
  }

  // ── Die Spalte als Schublade ─────────────────────────────────────────

  /**
   * Auf schmalen Fenstern liegt die Navigationsspalte links ausserhalb des
   * Bildes; der Knopf mit den drei Strichen im Balken holt sie herein.
   * Escape, ein Klick daneben oder ein breiter werdendes Fenster schliessen
   * sie wieder. Ob sie offen steht, sagt EINE Klasse an <html> - das
   * Stylesheet entscheidet, was das heisst (auf breiten Fenstern: nichts).
   */
  function bindSideDrawer() {
    const toggle = document.querySelector(".side-toggle");
    const side = document.getElementById("site-side");
    const scrim = document.querySelector(".side-scrim");
    if (!toggle || !side) return;

    const root = document.documentElement;
    const isOpen = () => root.classList.contains("side-open");
    const set = (open) => {
      root.classList.toggle("side-open", open);
      toggle.setAttribute("aria-expanded", String(open));
      if (scrim) scrim.hidden = !open;
    };

    toggle.addEventListener("click", () => {
      set(!isOpen());
      //  Der Fokus folgt in die Schublade, damit die Tastatur dort weitergeht.
      if (isOpen()) side.querySelector("a")?.focus();
    });
    scrim?.addEventListener("click", () => set(false));
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !isOpen()) return;
      set(false);
      toggle.focus();
    });
    //  Wird das Fenster breit genug fuer die feste Spalte, gibt es keine
    //  Schublade mehr - und keinen Schleier, der dann noch darueber laege.
    window.matchMedia("(min-width: 901px)").addEventListener("change", (event) => {
      if (event.matches) set(false);
    });
  }

  //  Die Skripte stehen am Ende des <body>, der Rahmen ist also schon da.
  const signOutButton = document.getElementById("sign-out");
  if (signOutButton) signOutButton.addEventListener("click", signOut);
  headerDrop(document.getElementById("bell-button"), document.getElementById("bell-panel"), fillNotifications);
  headerDrop(document.getElementById("account-button"), document.getElementById("account-panel"),
    (panel) => panel.querySelector(".menu-row")?.focus());
  bindSearchShortcut();
  bindSideDrawer();
  //  Die Platzhalter, die schon im HTML stehen, auf denselben Takt.
  syncSheen();
  resumePendingLink();

  return {
    api, ApiError, ensureCsrf, me, el, notice, formatDuration, formatDate, formatRelative,
    copyText, param, signInUrl, signInButton, clipCard, collectionCard, packCard, motionCard, entryCard, packDialog,
    packCandidates,
    previewObserver,
    icon, iconButton, discordButton, setIconState, popover, closePopover, signInHint, signedIn,
    likeButton, saveButton, collectionDialog, profileHref, releasePreviews,
    toast, toastError, confirmDialog, copyLink, pulse, placeholderCards, skeletonRows, avatar, paths, pathKey,
    notificationRow, profileLink,
  };
})();
