(() => {
  "use strict";

  const language = new URLSearchParams(window.location.search).get("lang") === "sv" ? "sv" : "en";
  const copy = {
    en: {
      skip: "Skip to content",
      preview: "Local preview",
      heading: "Combine your chapters",
      introduction: "Bring four or five saved chapters together. Review one continuous story before downloading it as a PDF.",
      chapterHeading: "Saved chapters",
      chapterHelp: "Choose four or five chapters. Move them into the order you want to read them.",
      chapterOrder: "Saved chapter order",
      loading: "Loading saved chapters…",
      storyHeading: "Your new story",
      titleLabel: "Story title",
      titleHelp: "Optional. Leave this blank to use the suggested title.",
      modeHelp: "This preview uses fictional chapters and sample polishing.",
      compose: "Combine chapters",
      composing: "Combining chapters…",
      progress: "Putting your chapters together. Please wait.",
      reviewHeading: "Review your story",
      reviewHelp: "Read through the story to check that it sounds like you.",
      download: "Download PDF",
      staleHelp: "The chapter selection or title has changed. Combine again to update this story.",
      loadError: "Could not load the saved chapters. Reload the page to try again.",
      composeError: "The story could not be combined. Your choices are still here. Try again.",
      changed: "A saved chapter changed. Reload the page to choose its latest version.",
      titleError: "Use 120 characters or fewer for the title.",
      selectError: "Choose four or five saved chapters.",
      maxError: "Five chapters are selected. Clear one to choose a different chapter.",
      ready: "Your combined story is ready to review.",
      down: (name) => `Move ${name} down`,
      up: (name) => `Move ${name} up`,
      moved: (name, position) => `${name} moved to position ${position}.`,
      count: (n) => `${n} selected`,
      position: (n) => `Position ${n}`,
      previewResult: "The story uses sample polishing in this local preview.",
      details: (n, words) => `${n} chapters · ${words} words`,
      words: (n) => `${n} words`,
    },
    sv: {
      skip: "Hoppa till innehållet",
      preview: "Lokal förhandsvisning",
      heading: "Sätt ihop dina kapitel",
      introduction: "Samla fyra eller fem sparade kapitel. Läs igenom berättelsen innan du laddar ner den som PDF.",
      chapterHeading: "Sparade kapitel",
      chapterHelp: "Välj fyra eller fem kapitel. Flytta kapitlen tills de ligger i den ordning du vill läsa dem.",
      chapterOrder: "Ordning för sparade kapitel",
      loading: "Hämtar sparade kapitel …",
      storyHeading: "Din nya berättelse",
      titleLabel: "Berättelsens titel",
      titleHelp: "Frivilligt. Lämna fältet tomt för att använda den föreslagna titeln.",
      modeHelp: "Förhandsvisningen använder fiktiva kapitel och exempel på språkbearbetning.",
      compose: "Sätt ihop kapitlen",
      composing: "Sätter ihop kapitlen …",
      progress: "Kapitlen sätts ihop. Vänta en stund.",
      reviewHeading: "Läs igenom berättelsen",
      reviewHelp: "Läs igenom berättelsen och kontrollera att den låter som du.",
      download: "Ladda ner PDF",
      staleHelp: "Kapitelvalet eller titeln har ändrats. Sätt ihop kapitlen igen för att uppdatera berättelsen.",
      loadError: "De sparade kapitlen gick inte att hämta. Ladda om sidan och försök igen.",
      composeError: "Det gick inte att sätta ihop berättelsen. Dina val finns kvar. Försök igen.",
      changed: "Ett sparat kapitel har ändrats. Ladda om sidan för att välja den senaste versionen.",
      titleError: "Titeln får innehålla högst 120 tecken.",
      selectError: "Välj fyra eller fem sparade kapitel.",
      maxError: "Fem kapitel är valda. Avmarkera ett för att välja ett annat kapitel.",
      ready: "Berättelsen är klar att läsa igenom.",
      down: (name) => `Flytta ${name} nedåt`,
      up: (name) => `Flytta ${name} uppåt`,
      moved: (name, position) => `${name} flyttades till plats ${position}.`,
      count: (n) => `${n} valda`,
      position: (n) => `Plats ${n}`,
      previewResult: "Berättelsen visar ett exempel på språkbearbetning i den lokala förhandsvisningen.",
      details: (n, words) => `${n} kapitel · ${words} ord`,
      words: (n) => `${n} ord`,
    },
  }[language];

  document.documentElement.lang = language;
  document.title = `Memy · ${copy.heading}`;
  document.querySelectorAll("[data-text]").forEach((element) => {
    element.textContent = copy[element.dataset.text];
  });
  document.querySelector(`.languages [hreflang="${language}"]`).setAttribute("aria-current", "page");
  document.getElementById("languages").setAttribute("aria-label", language === "sv" ? "Språk" : "Language");

  const form = document.getElementById("combine-form");
  const list = document.getElementById("chapters");
  const count = document.getElementById("count");
  const titleInput = document.getElementById("story-title");
  const combine = document.getElementById("compose");
  const status = document.getElementById("status");
  const loading = document.getElementById("loading");
  const result = document.getElementById("result");
  const resultTitle = document.getElementById("result-title");
  const resultCount = document.getElementById("result-count");
  const reviewNote = document.getElementById("review-note");
  const story = document.getElementById("story");
  const staleNote = document.getElementById("stale-note");
  const download = document.getElementById("download");
  const number = new Intl.NumberFormat(language);
  const storageKey = `memy-book-preview-${language}`;
  const previewId = /^[a-f0-9-]{16,64}$/i;

  let chapters = new Map();
  let selected = [];
  let busy = false;
  let finished = null;
  let requestKey = null;
  let requestPayload = null;

  list.setAttribute("aria-label", copy.chapterOrder);

  function showStatus(message = "", isError = false) {
    status.textContent = message;
    status.classList.toggle("error", isError);
    status.hidden = !message;
  }

  function currentPayload() {
    return {
      language,
      title: titleInput.value.trim(),
      chapters: selected.map((id) => ({id, revision: chapters.get(id).revision})),
    };
  }

  function refreshControls() {
    const titleLength = Array.from(titleInput.value.trim()).length;
    titleInput.setAttribute("aria-invalid", String(titleLength > 120));
    titleInput.readOnly = busy;
    combine.disabled = busy || selected.length < 4 || titleLength > 120;
    combine.textContent = busy ? copy.composing : copy.compose;
    count.textContent = copy.count(selected.length);
    if (finished) {
      const stale = finished.payload !== JSON.stringify(currentPayload());
      staleNote.hidden = !stale;
      download.hidden = stale;
    }
  }

  function newElement(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  }

  function moveButton(chapter, position, offset) {
    const button = newElement("button", "move", offset < 0 ? "↑" : "↓");
    const label = offset < 0 ? copy.up(chapter.title) : copy.down(chapter.title);
    button.type = "button";
    button.title = label;
    button.dataset.action = offset < 0 ? "up" : "down";
    button.setAttribute("aria-label", label);
    button.disabled = busy || position + offset < 0 || position + offset >= selected.length;
    button.addEventListener("click", () => {
      const next = position + offset;
      [selected[position], selected[next]] = [selected[next], selected[position]];
      showStatus(copy.moved(chapter.title, next + 1));
      renderChapters(chapter.id, button.dataset.action);
    });
    return button;
  }

  function renderChapters(focusId, focusAction) {
    const ordered = [...selected, ...Array.from(chapters.keys()).filter((id) => !selected.includes(id))];
    list.replaceChildren();
    for (const id of ordered) {
      const chapter = chapters.get(id);
      const position = selected.indexOf(id);
      const row = newElement("li", "chapter");
      row.dataset.chapter = id;
      const label = newElement("label");
      const check = newElement("input");
      check.type = "checkbox";
      check.checked = position >= 0;
      check.disabled = busy;
      check.setAttribute("aria-label", chapter.title);
      check.addEventListener("change", () => {
        if (check.checked && selected.length >= 5) {
          check.checked = false;
          showStatus(copy.maxError, true);
          return;
        }
        selected = check.checked ? [...selected, id] : selected.filter((value) => value !== id);
        showStatus();
        renderChapters(id);
      });
      const labelText = newElement("span");
      labelText.append(newElement("strong", "", chapter.title));
      const detail = [
        position >= 0 ? copy.position(position + 1) : "",
        Number.isInteger(chapter.word_count) ? copy.words(number.format(chapter.word_count)) : "",
      ].filter(Boolean).join(" · ");
      if (detail) labelText.append(newElement("small", "quiet", detail));
      label.append(check, labelText);
      row.append(label);
      if (position >= 0) {
        const movement = newElement("div", "chapter-order");
        movement.append(moveButton(chapter, position, -1), moveButton(chapter, position, 1));
        row.append(movement);
      }
      list.append(row);
      if (id === focusId) {
        const match = focusAction && row.querySelector(`button[data-action="${focusAction}"]:not(:disabled)`);
        const anotherMove = focusAction && row.querySelector("button:not(:disabled)");
        (match || anotherMove || check).focus({preventScroll: true});
      }
    }
    refreshControls();
  }

  function displayBook(book, payload, shouldFocus) {
    if (!book || typeof book.id !== "string" || !previewId.test(book.id) || book.language !== language ||
      typeof book.title !== "string" || !book.title.trim() ||
      !Array.isArray(book.chapters) || ![4, 5].includes(book.chapters.length) ||
      book.chapters.some((chapter) => !chapter || typeof chapter.title !== "string" ||
        !Array.isArray(chapter.paragraphs) || !chapter.paragraphs.length ||
        chapter.paragraphs.some((paragraph) => typeof paragraph !== "string" || !paragraph.trim()))) {
      throw new Error("Invalid story payload");
    }

    finished = {payload};
    resultTitle.textContent = book.title;
    const words = Number.isInteger(book.word_count) ? book.word_count : book.chapters.flatMap((chapter) =>
      chapter.paragraphs.flatMap((paragraph) => paragraph.trim().split(/\s+/))).length;
    resultCount.textContent = copy.details(book.chapters.length, number.format(words));
    reviewNote.textContent = book.mode === "ai" ? copy.reviewHelp : `${copy.reviewHelp} ${copy.previewResult}`;
    story.replaceChildren();
    if (typeof book.introduction === "string" && book.introduction.trim()) {
      story.append(newElement("p", "", book.introduction));
    }
    for (const chapter of book.chapters) {
      const section = newElement("section");
      if (chapter.title.trim()) section.append(newElement("h3", "", chapter.title));
      for (const paragraph of chapter.paragraphs) section.append(newElement("p", "", paragraph));
      story.append(section);
    }
    if (typeof book.ending === "string" && book.ending.trim()) {
      story.append(newElement("p", "", book.ending));
    }
    download.href = `/api/book/${encodeURIComponent(book.id)}/pdf?lang=${language}`;
    result.hidden = false;
    refreshControls();
    if (shouldFocus) resultTitle.focus();
  }

  function storePreview(bookId, payload) {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({bookId, payload}));
    } catch (_error) {
      // Private browsing can disable session storage.
    }
  }

  async function restorePreview() {
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem(storageKey));
    } catch (_error) {
      return;
    }
    if (!saved || typeof saved.bookId !== "string" || !previewId.test(saved.bookId) || !saved.payload ||
      saved.payload.language !== language || typeof saved.payload.title !== "string" ||
      !Array.isArray(saved.payload.chapters)) return;
    const ordered = saved.payload.chapters;
    if (![4, 5].includes(ordered.length) ||
      !ordered.every((chapter) => chapter && Number.isInteger(chapter.revision) &&
        chapters.get(chapter.id)?.revision === chapter.revision) ||
      new Set(ordered.map(({id}) => id)).size !== ordered.length) return;
    try {
      const response = await fetch(`/api/book/${encodeURIComponent(saved.bookId)}?lang=${language}`);
      if (!response.ok) return;
      const book = await response.json();
      selected = ordered.map(({id}) => id);
      titleInput.value = saved.payload.title;
      renderChapters();
      displayBook(book, JSON.stringify(saved.payload), false);
    } catch (_error) {
      // Saved chapters are still available if the local preview was restarted.
    }
  }

  titleInput.addEventListener("input", () => {
    if (Array.from(titleInput.value.trim()).length > 120) showStatus(copy.titleError, true);
    else showStatus();
    refreshControls();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    if (![4, 5].includes(selected.length)) {
      showStatus(copy.selectError, true);
      return;
    }
    const payload = currentPayload();
    if (Array.from(payload.title).length > 120) {
      showStatus(copy.titleError, true);
      titleInput.focus();
      return;
    }
    const body = JSON.stringify(payload);
    if (requestPayload !== body) {
      requestPayload = body;
      requestKey = window.crypto.randomUUID();
    }
    busy = true;
    showStatus(copy.progress);
    renderChapters();
    let completed = false;
    try {
      const response = await fetch(`/api/book/compose?lang=${language}`, {
        method: "POST",
        headers: {"Content-Type": "application/json", "Idempotency-Key": requestKey},
        body,
      });
      if (!response.ok) {
        showStatus(response.status === 409 ? copy.changed : copy.composeError, true);
        return;
      }
      const book = await response.json();
      displayBook(book, body, true);
      storePreview(book.id, payload);
      showStatus(copy.ready);
      completed = true;
    } catch (_error) {
      showStatus(copy.composeError, true);
    } finally {
      busy = false;
      renderChapters();
      if (!completed) combine.focus({preventScroll: true});
    }
  });

  async function load() {
    try {
      const response = await fetch(`/api/book/chapters?lang=${language}`);
      if (!response.ok) throw new Error("Could not load chapters");
      const saved = await response.json();
      if (!Array.isArray(saved.items) || saved.items.some((chapter) =>
        !chapter || typeof chapter.id !== "string" || typeof chapter.title !== "string" ||
        !Number.isInteger(chapter.revision))) throw new Error("Invalid saved chapters");
      chapters = new Map(saved.items.map((chapter) => [chapter.id, chapter]));
      selected = Array.from(chapters.keys()).slice(0, 4);
      loading.hidden = true;
      await restorePreview();
      titleInput.disabled = false;
      renderChapters();
    } catch (_error) {
      loading.textContent = copy.loadError;
    }
  }

  void load();
})();
