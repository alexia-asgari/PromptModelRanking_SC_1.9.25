// app.js
(function () {
  "use strict";

  let draggedCard = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function clampText(s, n) {
    if (!s) return "";
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
  }

  function normalizeSurveyData(raw) {
    // Supports either:
    // 1) window.SURVEY_DATA = { surveyId, surveyTitle, intro, questions: [...] }
    // 2) window.SURVEY_DATA = [ ...questions ]  (legacy)
    if (Array.isArray(raw)) {
      return { surveyId: "PromptTest", surveyTitle: "Prompt Response Ranking", intro: "", questions: raw };
    }
    if (raw && Array.isArray(raw.questions)) return raw;
    throw new Error("Invalid SURVEY_DATA format. Expected {questions:[...]} or an array of questions.");
  }

  function ensureBlocks(question) {
    // Normalize prompt:
    // - promptBlocks preferred
    // - fallback to promptText/promptImage if present
    if (!Array.isArray(question.promptBlocks)) {
      const blocks = [];
      if (typeof question.promptText === "string" && question.promptText.trim()) {
        blocks.push({ type: "text", value: question.promptText });
      }
      if (typeof question.promptImage === "string" && question.promptImage.trim()) {
        blocks.push({ type: "image", src: question.promptImage, alt: question.title ? `${question.title} image` : "Prompt image" });
      }
      question.promptBlocks = blocks;
    }

    // Normalize responses:
    question.responses = question.responses || [];
    question.responses.forEach((r) => {
      if (!Array.isArray(r.contentBlocks)) {
        const blocks = [];
        if (typeof r.fullText === "string" && r.fullText.trim()) {
          blocks.push({ type: "text", value: r.fullText });
        }
        if (typeof r.image === "string" && r.image.trim()) {
          blocks.push({ type: "image", src: r.image, alt: `${r.shortLabel || r.id} image` });
        }
        r.contentBlocks = blocks;
      }
    });

    return question;
  }

  function blocksToText(blocks) {
    if (!Array.isArray(blocks)) return "";
    return blocks
      .filter((b) => b && b.type === "text" && typeof b.value === "string")
      .map((b) => b.value)
      .join("\n\n");
  }

  function firstImageSrc(blocks) {
    if (!Array.isArray(blocks)) return null;
    const img = blocks.find((b) => b && b.type === "image" && typeof b.src === "string" && b.src.trim());
    return img ? img.src : null;
  }

  function renderBlocks(container, blocks) {
    container.innerHTML = "";
    (blocks || []).forEach((b) => {
      if (!b || !b.type) return;
      if (b.type === "text") {
        const p = document.createElement("p");
        p.textContent = b.value || "";
        container.appendChild(p);
      } else if (b.type === "image") {
        const img = document.createElement("img");
        img.src = b.src;
        img.alt = b.alt || "image";
        img.loading = "lazy";
        img.addEventListener("click", () => openLightbox(img.src, img.alt));
        container.appendChild(img);
      }
    });
  }

  // Elements
  const nameGate = $("#nameGate");
  const nameInput = $("#nameInput");
  const startBtn = $("#startBtn");

  const app = $("#app");
  const heading = $("#heading");
  const qIndexEl = $("#qIndex");
  const qTotalEl = $("#qTotal");

  const prevBtn = $("#prevBtn");
  const nextBtn = $("#nextBtn");
  const nextBtnBottom = $("#nextBtnBottom");
  const resetBtn = $("#resetBtn");
  const submitBtn = $("#submitBtn");

  const promptContent = $("#promptContent");
  const responseBank = $("#responseBank");
  const commentInput = $("#commentInput");
  const statusEl = $("#status");

  const modalOverlay = $("#modalOverlay");
  const modalClose = $("#modalClose");
  const modalTitle = $("#modalTitle");
  const modalPromptContent = $("#modalPromptContent");
  const modalResponseContent = $("#modalResponseContent");
  const modalCommentInput = $("#modalCommentInput");

  const thanksOverlay = $("#thanksOverlay");
  const thanksClose = $("#thanksClose");
  const thanksMessage = $("#thanksMessage");

  const lightbox = $("#lightbox");
  const lightboxImg = $("#lightboxImg");
  const lightboxClose = $("#lightboxClose");

  // State
  let survey = null;
  let participantName = "";
  let qIndex = 0;

  // answers[questionId] = { rank1:"A", rank2:"B", ... } etc
  const answers = {};
  const startedAt = new Date().toISOString();

  function getCurrentQuestion() {
    return survey.questions[qIndex];
  }

  function setStatus(msg, isError = false) {
    statusEl.textContent = msg || "";
    statusEl.style.color = isError ? "var(--danger)" : "var(--muted)";
  }

  function enterApp() {
    nameGate.classList.add("hidden");
    nameGate.setAttribute("aria-hidden", "true");
    app.classList.remove("hidden");
    app.setAttribute("aria-hidden", "false");
    renderQuestion();
  }

  function ensureAnswerSlot(questionId) {
    if (!answers[questionId]) {
      answers[questionId] = {
        ranks: { 1: null, 2: null, 3: null, 4: null },
        // Optional overall notes for the prompt
        comment: "",
        // Required, per-response comments (keyed by response id: A/B/C/D)
        responseComments: {}
      };
    }
    return answers[questionId];
  }

  function ensureResponseCommentKeys(question, ans) {
    const ids = (question.responses || []).map((r) => r.id);
    ans.responseComments = ans.responseComments || {};
    ids.forEach((rid) => {
      if (typeof ans.responseComments[rid] !== "string") ans.responseComments[rid] = "";
    });
  }

  function getRequiredComment(questionId, responseId) {
    const ans = ensureAnswerSlot(questionId);
    return (ans.responseComments && ans.responseComments[responseId]) || "";
  }

  function setRequiredComment(questionId, responseId, value) {
    const ans = ensureAnswerSlot(questionId);
    ans.responseComments = ans.responseComments || {};
    ans.responseComments[responseId] = value || "";
  }

  function renderQuestion() {
    const q = ensureBlocks(getCurrentQuestion());
    const total = survey.questions.length;

    qIndexEl.textContent = String(qIndex + 1);
    qTotalEl.textContent = String(total);

    const headingTpl = q.questionHeadingTemplate || `Hi {name} — Question ${qIndex + 1} of ${total}`;
    heading.textContent = headingTpl.replace("{name}", participantName);

    renderBlocks(promptContent, q.promptBlocks);

    // Build bank cards
    responseBank.innerHTML = "";
    const cardOrder = q.responses.map((r) => r.id);

    // Ensure answer state exists
    const ans = ensureAnswerSlot(q.id);
    ensureResponseCommentKeys(q, ans);

    // Comments
    if (commentInput) {
      commentInput.value = ans.comment || "";
      commentInput.dataset.questionId = String(q.id);
    }

    // Clear timeline slots
    $$(".slot-drop").forEach((slot) => {
      slot.innerHTML = "";
      slot.classList.remove("over");
    });

    // Place already-ranked items into slots (if any)
    Object.entries(ans.ranks).forEach(([rank, rid]) => {
      if (!rid) return;
      const r = q.responses.find((x) => x.id === rid);
      if (!r) return;
      const slot = document.querySelector(`.slot-drop[data-rank="${rank}"]`);
      if (!slot) return;

      const card = makeCard(q, r, true);
      card.classList.add("in-slot");
      slot.appendChild(makeRankedRow(q, r, card));
    });

    // Remaining go to bank
    const ranked = new Set(Object.values(ans.ranks).filter(Boolean));
    cardOrder
      .filter((rid) => !ranked.has(rid))
      .forEach((rid) => {
        const r = q.responses.find((x) => x.id === rid);
        responseBank.appendChild(makeCard(q, r, false));
      });

    // Buttons
    prevBtn.disabled = qIndex === 0;
    nextBtn.disabled = qIndex >= total - 1;
    if (nextBtnBottom) nextBtnBottom.disabled = qIndex >= total - 1;
    submitBtn.disabled = qIndex < total - 1; // submit on last question

    updateStatusForQuestion(q);

    attachDnDHandlers(q);
    attachBankDnDHandlers(q);
  }

  function makeCard(question, response, inTimeline) {
    const el = document.createElement("div");
    el.className = "card";
    el.setAttribute("draggable", "true");
    el.dataset.responseId = response.id;

    const tag = document.createElement("div");
    tag.className = "tag";
    tag.textContent = response.id;

    const body = document.createElement("div");
    body.className = "body";
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = response.shortLabel || `Response ${response.id}`;

    const snippet = document.createElement("div");
    snippet.className = "snippet";

    const text = blocksToText(response.contentBlocks);
    snippet.textContent = clampText(text, inTimeline ? 120 : 170);

    body.appendChild(title);
    body.appendChild(snippet);

    el.appendChild(tag);
    el.appendChild(body);

    // If response has an image, show a thumbnail on the card
    const thumbSrc = firstImageSrc(response.contentBlocks);
    if (thumbSrc) {
      const img = document.createElement("img");
      img.className = "thumb";
      img.src = thumbSrc;
      img.alt = `${response.shortLabel || response.id} thumbnail`;
      img.loading = "lazy";
      img.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openLightbox(thumbSrc, img.alt);
      });
      el.appendChild(img);
    }

    // Open modal on click (not drag)
    el.addEventListener("click", (ev) => {
      // if dragging, ignore click
      if (el.classList.contains("dragging")) return;
      openModal(question, response);
    });

    // Drag handlers
    el.addEventListener("dragstart", (ev) => {
      draggedCard = el;
      el.classList.add("dragging");
      ev.dataTransfer.setData("text/plain", response.id);
      ev.dataTransfer.effectAllowed = "move";
    });
    el.addEventListener("dragend", () => {
      el.classList.remove("dragging");
      if (draggedCard === el) draggedCard = null;
    });

    return el;
  }

  function syncCommentUI(questionId, responseId, value) {
    const qid = String(questionId);
    const rid = String(responseId);
    const v = value || "";

    // Timeline view (ranked rows)
    document
      .querySelectorAll(`.ranked-row[data-question-id="${qid}"][data-response-id="${rid}"] textarea.response-comment`)
      .forEach((ta) => {
        if (ta.value !== v) ta.value = v;
      });

    // Modal view (currently-open response)
    if (
      modalCommentInput &&
      modalCommentInput.dataset.questionId === qid &&
      modalCommentInput.dataset.responseId === rid &&
      modalCommentInput.value !== v
    ) {
      modalCommentInput.value = v;
    }
  }

  function makeRankedRow(question, response, cardEl) {
    const row = document.createElement("div");
    row.className = "ranked-row";
    row.dataset.questionId = String(question.id);
    row.dataset.responseId = String(response.id);

    const ta = document.createElement("textarea");
    ta.className = "response-comment";
    ta.rows = 4;
    ta.placeholder = "What did you like? What was missing? Why is it ranked where it is?";
    ta.value = getRequiredComment(question.id, response.id);
    ta.addEventListener("input", () => {
      setRequiredComment(question.id, response.id, ta.value);
      syncCommentUI(question.id, response.id, ta.value);
      updateStatusForQuestion(question);
    });

    row.appendChild(cardEl);
    row.appendChild(ta);
    return row;
  }


  function moveCardToBank(card) {
    if (!card) return;
    // If the card is in a ranked row, remove the wrapper first (leave comment state intact)
    const wrapper = card.closest(".ranked-row");
    if (wrapper) wrapper.replaceWith(card);
    card.classList.remove("in-slot");
    // Avoid duplicates in bank (case: dragged duplicate created elsewhere)
    const rid = card.dataset.responseId;
    const existing = responseBank.querySelector(`.card[data-response-id="${rid}"]`);
    if (existing && existing !== card) {
      // Prefer keeping the existing bank card; discard the extra one
      card.remove();
      return;
    }
    responseBank.appendChild(card);
  }

  function findCardByResponseId(rid) {
    return (
      document.querySelector(`.card.dragging[data-response-id="${rid}"]`) ||
      (draggedCard && draggedCard.dataset.responseId === rid ? draggedCard : null) ||
      document.querySelector(`.card[data-response-id="${rid}"]`)
    );
  }

  function attachDnDHandlers(question) {
    const ans = ensureAnswerSlot(question.id);

    $$(".slot-drop").forEach((slot) => {
      slot.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        slot.classList.add("over");
        ev.dataTransfer.dropEffect = "move";
      });
      slot.addEventListener("dragleave", () => slot.classList.remove("over"));
      slot.addEventListener("drop", (ev) => {
        ev.preventDefault();
        slot.classList.remove("over");
        const rid = ev.dataTransfer.getData("text/plain");
        if (!rid) return;

        // If slot has existing card, move it back to bank
        const existing = slot.querySelector(".card");
        if (existing) {
          const existingId = existing.dataset.responseId;
          // clear existing from this rank
          const rank = Number(slot.dataset.rank);
          ans.ranks[rank] = null;
          moveCardToBank(existing);
        }

        // If rid is currently in another rank, clear that slot
        for (const [r, v] of Object.entries(ans.ranks)) {
          if (v === rid) {
            ans.ranks[Number(r)] = null;
            const otherSlot = document.querySelector(`.slot-drop[data-rank="${r}"]`);
            if (otherSlot) {
              otherSlot.innerHTML = "";
            }
          }
        }

        const card = findCardByResponseId(rid);
        if (!card) return;

        const rank = Number(slot.dataset.rank);
        ans.ranks[rank] = rid;

        // Move dragged card into slot
        slot.innerHTML = "";
        card.classList.add("in-slot");
        const resp = question.responses.find((x) => x.id === rid);
        if (resp) {
          slot.appendChild(makeRankedRow(question, resp, card));
        } else {
          // Fallback: keep card visible even if response not found
          slot.appendChild(card);
        }

        updateStatusForQuestion(question);
      });
    });
  }

  function attachBankDnDHandlers(question) {
    // allow dropping back into bank
    responseBank.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = "move";
    });

    responseBank.addEventListener("drop", (ev) => {
      ev.preventDefault();
      const rid = ev.dataTransfer.getData("text/plain");
      if (!rid) return;

      const ans = ensureAnswerSlot(question.id);

      // If rid is in a slot, clear it
      for (const [rank, v] of Object.entries(ans.ranks)) {
        if (v === rid) {
          ans.ranks[Number(rank)] = null;
          const slot = document.querySelector(`.slot-drop[data-rank="${rank}"]`);
          if (slot) slot.innerHTML = "";
        }
      }

      const card = findCardByResponseId(rid);
      if (!card) return;

      moveCardToBank(card);

      updateStatusForQuestion(question);
    });
  }

  function areRequiredCommentsComplete(question, ans) {
    ensureResponseCommentKeys(question, ans);
    return (question.responses || []).every((r) => {
      const v = (ans.responseComments && ans.responseComments[r.id]) || "";
      return v.trim().length > 0;
    });
  }

  function updateMissingMarkers(question) {
    const ans = ensureAnswerSlot(question.id);
    ensureResponseCommentKeys(question, ans);

    // Only mark missing in the timeline when the comment box is visible (ranked)
    (question.responses || []).forEach((r) => {
      const missing = !((ans.responseComments && ans.responseComments[r.id]) || "").trim();
      document
        .querySelectorAll(
          `.ranked-row[data-question-id="${String(question.id)}"][data-response-id="${String(r.id)}"] textarea.response-comment`
        )
        .forEach((ta) => ta.classList.toggle("missing", missing));
    });

    // Modal: mark missing for the currently-open response
    if (modalCommentInput && modalCommentInput.dataset.questionId === String(question.id)) {
      const rid = modalCommentInput.dataset.responseId;
      if (rid) {
        const missing = !((ans.responseComments && ans.responseComments[rid]) || "").trim();
        modalCommentInput.classList.toggle("missing", missing);
      }
    }
  }

  function updateStatusForQuestion(question) {
    const ans = ensureAnswerSlot(question.id);
    const ordered = [1, 2, 3, 4].map((r) => ans.ranks[r]);
    const completeRanks = ordered.every(Boolean);
    const completeComments = areRequiredCommentsComplete(question, ans);
    const ready = completeRanks && completeComments;
    if (!completeRanks) {
      setStatus("Drag all four responses onto the timeline to proceed.", false);
    } else if (!completeComments) {
      setStatus("Add a required comment for each ranked response to continue.", false);
    } else {
      setStatus("All ranked with comments. You can continue.", false);
    }

    updateMissingMarkers(question);

    // Gate next/submit based on completeness
    const total = survey.questions.length;
    if (qIndex < total - 1) {
      nextBtn.disabled = !ready;
       if (nextBtnBottom) nextBtnBottom.disabled = !ready;
    } else {
      submitBtn.disabled = !ready;
    }
  }

  function resetRanking() {
    const q = ensureBlocks(getCurrentQuestion());
    const ans = ensureAnswerSlot(q.id);
    ans.ranks = { 1: null, 2: null, 3: null, 4: null };
    // Keep comments, but rebuild UI to clear any slot wrappers
    renderQuestion();
  }

  function openModal(question, response) {
    modalTitle.textContent = `${question.title} — ${response.shortLabel || response.id}`;
    renderBlocks(modalPromptContent, question.promptBlocks);
    renderBlocks(modalResponseContent, response.contentBlocks);

    if (modalCommentInput) {
      const ans = ensureAnswerSlot(question.id);
      ensureResponseCommentKeys(question, ans);
      modalCommentInput.dataset.questionId = String(question.id);
      modalCommentInput.dataset.responseId = String(response.id);
      modalCommentInput.value = getRequiredComment(question.id, response.id);
      modalCommentInput.classList.toggle("missing", !modalCommentInput.value.trim());
    }

    modalOverlay.classList.remove("hidden");
    modalOverlay.setAttribute("aria-hidden", "false");
  }

  function closeModal() {
    modalOverlay.classList.add("hidden");
    modalOverlay.setAttribute("aria-hidden", "true");
  }

  function openLightbox(src, alt) {
    lightboxImg.src = src;
    lightboxImg.alt = alt || "Fullscreen";
    lightbox.classList.remove("hidden");
    lightbox.setAttribute("aria-hidden", "false");
  }

  function closeLightbox() {
    lightbox.classList.add("hidden");
    lightbox.setAttribute("aria-hidden", "true");
    lightboxImg.src = "";
  }

  function buildResults() {
    const completedAt = new Date().toISOString();
    const out = {
      surveyId: survey.surveyId || "PromptTest",
      surveyTitle: survey.surveyTitle || "Prompt Response Ranking",
      participantName,
      startedAt,
      completedAt,
      answers: survey.questions.map((qRaw) => {
        const q = ensureBlocks({ ...qRaw });
        const ans = ensureAnswerSlot(q.id);
        const rankingBestToWorst = [1, 2, 3, 4].map((r) => ans.ranks[r]);
        ensureResponseCommentKeys(q, ans);
        const commentsByResponse = { ...(ans.responseComments || {}) };
        const rankingWithComments = [1, 2, 3, 4].map((r) => {
          const respId = ans.ranks[r];
          return {
            rank: r,
            responseId: respId,
            comment: respId ? commentsByResponse[respId] || "" : ""
          };
        });
        return {
          promptId: q.id,
          promptTitle: q.title,
          rankingBestToWorst,
          comment: ans.comment || "",
          commentsByResponse,
          rankingWithComments
        };
      })
    };
    return out;
  }

  function downloadJSON(obj) {
    const iso = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
    const safeName = participantName.trim().replace(/[^\w\-]+/g, "_") || "Participant";
    const prefix = (survey.surveyId || "PromptTest").replace(/[^\w\-]+/g, "");
    const filename = `${prefix}_${iso}_${safeName}.json`;

    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return filename;
  }

  function openThanks(filename) {
    if (!thanksOverlay || !thanksMessage) {
      // Minimal fallback
      window.alert(`Thank you for completing the survey.\n\nPlease send the downloaded file: ${filename} to Katie Wood.`);
      return;
    }
    thanksMessage.textContent = `Thank you for completing the survey. Please send the downloaded file: ${filename} to Katie Wood.`;
    thanksOverlay.classList.remove("hidden");
    thanksOverlay.setAttribute("aria-hidden", "false");
  }

  function closeThanks() {
    if (!thanksOverlay) return;
    thanksOverlay.classList.add("hidden");
    thanksOverlay.setAttribute("aria-hidden", "true");
  }

  function goNext() {
    if (qIndex >= survey.questions.length - 1) return;
    qIndex += 1;
    renderQuestion();
  }

  function goPrev() {
    if (qIndex <= 0) return;
    qIndex -= 1;
    renderQuestion();
  }

  // Event wiring
  startBtn.addEventListener("click", () => {
    const v = (nameInput.value || "").trim();
    if (!v) {
      nameInput.focus();
      return;
    }
    participantName = v;
    enterApp();
  });

  if (commentInput) {
    commentInput.addEventListener("input", () => {
      const q = ensureBlocks(getCurrentQuestion());
      const ans = ensureAnswerSlot(q.id);
      ans.comment = commentInput.value || "";
    });
  }

  if (modalCommentInput) {
    modalCommentInput.addEventListener("input", () => {
      const qid = Number(modalCommentInput.dataset.questionId || "");
      const rid = modalCommentInput.dataset.responseId;
      if (!qid || !rid) return;
      setRequiredComment(qid, rid, modalCommentInput.value || "");
      syncCommentUI(qid, rid, modalCommentInput.value || "");

      const cur = ensureBlocks(getCurrentQuestion());
      if (cur && cur.id === qid) {
        updateStatusForQuestion(cur);
      }
    });
  }


  nameInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") startBtn.click();
  });

  prevBtn.addEventListener("click", goPrev);
  nextBtn.addEventListener("click", goNext);
  if (nextBtnBottom) nextBtnBottom.addEventListener("click", goNext);
  resetBtn.addEventListener("click", resetRanking);

  submitBtn.addEventListener("click", () => {
    // Defensive validation across all questions
    for (let i = 0; i < survey.questions.length; i++) {
      const q = ensureBlocks(survey.questions[i]);
      const ans = ensureAnswerSlot(q.id);
      const ranksComplete = [1, 2, 3, 4].every((r) => !!ans.ranks[r]);
      const commentsComplete = areRequiredCommentsComplete(q, ans);
      if (!ranksComplete || !commentsComplete) {
        qIndex = i;
        renderQuestion();
        setStatus(
          !ranksComplete
            ? "Please rank all four responses before submitting."
            : "Please add a required comment for each ranked response before submitting.",
          true
        );
        return;
      }
    }

    const filename = downloadJSON(buildResults());
    setStatus("Downloaded your results JSON.", false);
    openThanks(filename);
  });

  modalClose.addEventListener("click", closeModal);
  modalOverlay.addEventListener("click", (ev) => {
    if (ev.target === modalOverlay) closeModal();
  });

  if (thanksClose) thanksClose.addEventListener("click", closeThanks);
  if (thanksOverlay) {
    thanksOverlay.addEventListener("click", (ev) => {
      if (ev.target === thanksOverlay) closeThanks();
    });
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (!lightbox.classList.contains("hidden")) closeLightbox();
      if (!modalOverlay.classList.contains("hidden")) closeModal();
      if (thanksOverlay && !thanksOverlay.classList.contains("hidden")) closeThanks();
    }
  });

  lightboxClose.addEventListener("click", closeLightbox);
  lightbox.addEventListener("click", (ev) => {
    if (ev.target === lightbox) closeLightbox();
  });

  // Init
  window.addEventListener("DOMContentLoaded", () => {
    try {
      survey = normalizeSurveyData(window.SURVEY_DATA);
      if (!survey.questions || !survey.questions.length) throw new Error("No questions found in SURVEY_DATA.");
      qTotalEl.textContent = String(survey.questions.length);

      // Disable next/submit until ranked
      nextBtn.disabled = true;
      if (nextBtnBottom) nextBtnBottom.disabled = true;
      submitBtn.disabled = true;
    } catch (e) {
      console.error(e);
      nameGate.classList.add("hidden");
      app.classList.remove("hidden");
      heading.textContent = "Error loading survey data";
      promptContent.textContent = String(e && e.message ? e.message : e);
      setStatus("Check the browser console for details.", true);
    }
  });
})();
