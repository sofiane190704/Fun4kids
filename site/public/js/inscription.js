// Fun4Kids — 3-step inscription flow (activity -> form -> recap/submit -> confirmation).
// Mirrors the pricing/recap logic from the original design, submits to
// POST /api/inscription which appends a row to a per-activity CSV file.
(function () {
  const LABELS = { academie: 'Académie de futsal', anniv: 'Anniversaire', stage: 'Stage', sejour: 'Séjour sportif' };

  // Une entrée par semaine de stage affichée sur stages.html. `bands` liste
  // les tranches d'âge proposées (une seule pour un stage à prix unique,
  // comme le Stage de Futsal) ; `label` est le texte affiché dans le menu
  // déroulant ET la valeur soumise par le <select> (seule source de vérité
  // pour la tranche — voir bandForLabel ci-dessous : on ne suit plus l'état
  // via un champ cachéséparé, pour éviter tout désync entre ce qui est
  // affiché et ce qui est effectivement soumis). `id` reste la clé stable
  // utilisée pour le calcul du prix, envoyée dans stage_age_band juste avant
  // la soumission. Même table que lib/payment.js (STAGE_PRICES_CENTS) ; le
  // serveur recalcule de toute façon le montant final à partir de
  // stage_semaine_slug + stage_age_band (et, en secours, du libellé lui-même).
  // `min` = âge à partir duquel la tranche s'applique (sert à la
  // restriction automatique ci-dessous — ageYearsFromBirthdate /
  // eligibleStageBand) ; la tranche suivante (par `min` croissant) fixe la
  // borne haute, implicitement.
  const STAGE_WEEKS = {
    'petits-lutins': {
      label: 'Les petits lutins — 21 au 24 décembre',
      bands: [
        { id: 'young', min: 2.5, range: '2,5 – 5 ans', price: '70 €', label: '2,5 – 5 ans (70 €)' },
        { id: 'old', min: 6, range: '6 – 12 ans', price: '80 €', label: '6 – 12 ans (80 €)' },
      ],
      garderie: { matin: 'Matin (dès 7h15)', soir: "Soir (jusqu'à 18h)" },
    },
    'fabrique-etoiles': {
      label: 'La fabrique aux étoiles — 28 au 31 décembre',
      bands: [
        { id: 'young', min: 2.5, range: '2,5 – 5 ans', price: '70 €', label: '2,5 – 5 ans (70 €)' },
        { id: 'old', min: 6, range: '6 – 12 ans', price: '80 €', label: '6 – 12 ans (80 €)' },
      ],
      garderie: { matin: 'Matin (dès 7h15)', soir: "Soir (jusqu'à 18h)" },
    },
    'futsal-noel': {
      label: 'Stage de Futsal — 28 au 30 décembre',
      bands: [
        { id: 'flat', min: 6, range: '6 – 15 ans', price: '60 €', label: '6 – 15 ans (60 €)' },
      ],
      garderie: { matin: 'Matin (dès 8h)', soir: "Soir (jusqu'à 17h)" },
    },
  };

  // Un séjour par ligne — `label` est le texte affiché dans le menu
  // déroulant ET la valeur soumise par le <select> (même logique que
  // STAGE_WEEKS ci-dessus : seule source de vérité pour la session). `price`/
  // `note` alimentent le récapitulatif ; `ageHint` affiche la tranche d'âge
  // propre à ce séjour sous le menu. Même table que lib/payment.js
  // (SEJOUR_PRICES_CENTS) ; le serveur recalcule de toute façon le montant
  // final à partir de sejour_session_slug.
  const SEJOUR_SESSIONS = {
    'rabat-maroc': {
      label: 'SAFA Trip — Rabat (Maroc) — 23 au 30 octobre 2027',
      price: '1 399 €',
      note: 'vol, transport, hébergement et pension complète inclus · payable en plusieurs fois',
      ageHint: 'dès 12 ans',
    },
  };
  const SESSION_PARAM_MAP = Object.fromEntries(
    Object.entries(SEJOUR_SESSIONS).map(([slug, s]) => [slug, s.label])
  );
  const SEJOUR_SESSION_SLUGS = Object.fromEntries(
    Object.entries(SESSION_PARAM_MAP).map(([slug, label]) => [label, slug])
  );

  function currentSejourSession(form) {
    const sel = form.querySelector('[name="sejour_session"]');
    const slug = (sel && SEJOUR_SESSION_SLUGS[sel.value]) || 'rabat-maroc';
    return SEJOUR_SESSIONS[slug] || SEJOUR_SESSIONS['rabat-maroc'];
  }

  // Académie : chaque catégorie a un âge minimum (et, pour Baby Futsal, un
  // maximum) — contrairement aux tranches de stage, plusieurs catégories
  // peuvent rester valables en même temps pour un même âge (ce sont des
  // types d'entraînement différents, pas une partition stricte).
  const ACADEMIE_CATEGORIES = [
    { label: 'Baby Futsal (2 – 3 ans)', min: 2, max: 4 },
    { label: 'Séances 4 – 99 ans', min: 4, max: 100 },
    { label: 'Entraînement spécifique (dès 6 ans)', min: 6, max: 100 },
    { label: 'Entraînement gardien (dès 6 ans)', min: 6, max: 100 },
  ];

  /** Âge exact en années (décimal) à partir d'une date de naissance
   *  "YYYY-MM-DD", ou null si la date est vide/invalide. */
  function ageYearsFromBirthdate(dateStr) {
    if (!dateStr) return null;
    const dob = new Date(dateStr + 'T00:00:00');
    if (isNaN(dob.getTime())) return null;
    const msPerYear = 365.25 * 24 * 3600 * 1000;
    const age = (Date.now() - dob.getTime()) / msPerYear;
    return age >= 0 ? age : null;
  }

  function childAge(form) {
    const input = form.querySelector('[name="child_naissance"]');
    return input ? ageYearsFromBirthdate(input.value) : null;
  }

  /** Index de la tranche de stage la plus haute dont l'âge atteint le
   *  minimum (bands triées par `min` croissant) — ou 0 si l'âge est
   *  inférieur à toutes les tranches (garde-fou, ne devrait pas arriver vu
   *  l'âge minimum des stages). */
  function eligibleStageBandIndex(week, age) {
    let idx = 0;
    week.bands.forEach((band, i) => { if (age >= band.min) idx = i; });
    return idx;
  }
  const SEMAINE_PARAM_MAP = Object.fromEntries(
    Object.entries(STAGE_WEEKS).map(([slug, week]) => [slug, week.label])
  );
  // Reverse of the map above — used to derive a stable filename slug
  // (data/stage-<slug>.xlsx) from the select's display label, so the
  // per-week workbook survives the wording changing slightly later.
  const STAGE_WEEK_SLUGS = Object.fromEntries(
    Object.entries(SEMAINE_PARAM_MAP).map(([slug, label]) => [label, slug])
  );

  function currentStageWeek(form) {
    const sel = form.querySelector('[name="stage_semaine"]');
    const slug = (sel && STAGE_WEEK_SLUGS[sel.value]) || 'petits-lutins';
    return STAGE_WEEKS[slug] || STAGE_WEEKS['petits-lutins'];
  }

  // Seule source de vérité pour la tranche d'âge : le libellé actuellement
  // affiché dans le <select>, jamais un état suivi séparément (c'est ce
  // second état, pouvant diverger de l'affichage, qui causait une
  // inscription facturée sur la mauvaise tranche).
  function bandForLabel(week, label) {
    return week.bands.find((b) => b.label === label) || week.bands[0];
  }

  // Régénère les options "Tranche d'âge" et "Garderie" selon la semaine de
  // stage choisie (le Stage de Futsal n'a qu'une tranche d'âge à prix
  // unique, et des horaires de garderie différents des autres semaines).
  // Dès que la date de naissance de l'enfant est connue, la tranche
  // d'âge incompatible est désactivée (impossible à sélectionner) et la
  // bonne est choisie automatiquement — c'est précisément ce choix manuel
  // qui a causé une inscription facturée sur la mauvaise tranche.
  function updateStageFields() {
    const form = document.getElementById('inscription-form');
    const ageSel = form.querySelector('[data-stage-age]');
    const garderieSel = form.querySelector('[data-stage-garderie]');
    const hint = form.querySelector('[data-stage-age-hint]');
    if (!ageSel) return;
    const week = currentStageWeek(form);

    ageSel.innerHTML = '';
    week.bands.forEach((band) => {
      const opt = document.createElement('option');
      opt.textContent = band.label;
      ageSel.appendChild(opt);
    });

    const age = childAge(form);
    if (age != null) {
      const targetIndex = eligibleStageBandIndex(week, age);
      Array.from(ageSel.options).forEach((opt, i) => { opt.disabled = i !== targetIndex; });
      ageSel.selectedIndex = targetIndex;
    } else {
      Array.from(ageSel.options).forEach((opt) => { opt.disabled = false; });
    }
    if (hint) hint.style.display = age != null && week.bands.length > 1 ? '' : 'none';

    if (garderieSel) {
      const options = ['Non merci', week.garderie.matin, week.garderie.soir, 'Matin et soir'];
      garderieSel.innerHTML = '';
      options.forEach((text) => {
        const opt = document.createElement('option');
        opt.textContent = text;
        garderieSel.appendChild(opt);
      });
    }
  }

  // Grise les catégories d'Académie hors de l'âge de l'enfant (ex. "Baby
  // Futsal 2-3 ans" pour un enfant de 8 ans) et bascule vers la première
  // catégorie restée valable si la sélection actuelle ne l'est plus. Si
  // aucune catégorie ne correspond (donnée de naissance aberrante), on
  // laisse tout sélectionnable plutôt que de bloquer l'inscription.
  function applyAcademieAgeRestriction() {
    const form = document.getElementById('inscription-form');
    const catSel = form.querySelector('[name="academie_categorie"]');
    const hint = form.querySelector('[data-academie-categorie-hint]');
    if (!catSel) return;
    const age = childAge(form);
    const options = Array.from(catSel.options);
    if (age == null) {
      options.forEach((opt) => { opt.disabled = false; });
      if (hint) hint.style.display = 'none';
      return;
    }
    let anyEligible = false;
    options.forEach((opt) => {
      const meta = ACADEMIE_CATEGORIES.find((c) => c.label === opt.textContent);
      const eligible = !meta || (age >= meta.min && age < meta.max);
      opt.disabled = !eligible;
      if (eligible) anyEligible = true;
    });
    if (!anyEligible) {
      options.forEach((opt) => { opt.disabled = false; });
      if (hint) hint.style.display = 'none';
      return;
    }
    if (catSel.selectedOptions[0] && catSel.selectedOptions[0].disabled) {
      const firstEligible = options.find((opt) => !opt.disabled);
      if (firstEligible) firstEligible.selected = true;
    }
    if (hint) hint.style.display = '';
  }

  let state = { step: 1, activity: null };

  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('inscription-form');
    const sendBtn = document.getElementById('send-request');
    const restartBtn = document.getElementById('restart');

    document.querySelectorAll('[data-pick]').forEach((btn) => {
      btn.addEventListener('click', () => pick(btn.getAttribute('data-pick')));
    });
    document.querySelectorAll('[data-go]').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(parseInt(btn.getAttribute('data-go'), 10)));
    });

    const academieFormule = form.querySelector('[data-academie-formule]');
    if (academieFormule) {
      academieFormule.addEventListener('change', updateAcademieJourVisibility);
    }

    const stageSemaine = form.querySelector('[name="stage_semaine"]');
    if (stageSemaine) stageSemaine.addEventListener('change', updateStageFields);
    const sejourSession = form.querySelector('[name="sejour_session"]');
    if (sejourSession) sejourSession.addEventListener('change', updateSejourChildTitle);
    const childNaissance = form.querySelector('[name="child_naissance"]');
    if (childNaissance) {
      childNaissance.addEventListener('change', () => {
        updateStageFields();
        applyAcademieAgeRestriction();
      });
    }
    updateStageFields();
    applyAcademieAgeRestriction();

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      goToStep(3);
      fillRecap();
    });

    sendBtn.addEventListener('click', submitInscription);
    restartBtn.addEventListener('click', () => {
      form.reset();
      state = { step: 1, activity: null };
      document.querySelectorAll('[data-fields]').forEach((el) => (el.style.display = 'none'));
      updateStageFields();
      applyAcademieAgeRestriction();
      goToStep(1);
    });

    // Deep-link: /inscription.html?activite=stage&semaine=petits-lutins
    const params = new URLSearchParams(window.location.search);
    const activite = params.get('activite');
    if (activite && LABELS[activite]) {
      pick(activite);
      const semaine = params.get('semaine');
      if (activite === 'stage' && semaine && SEMAINE_PARAM_MAP[semaine]) {
        const sel = form.querySelector('[name="stage_semaine"]');
        if (sel) sel.value = SEMAINE_PARAM_MAP[semaine];
        updateStageFields();
      }
      const session = params.get('session');
      if (activite === 'sejour' && session && SESSION_PARAM_MAP[session]) {
        const sel = form.querySelector('[name="sejour_session"]');
        if (sel) sel.value = SESSION_PARAM_MAP[session];
        updateSejourChildTitle();
      }
    }
  });

  function pick(activity) {
    state.activity = activity;
    showFieldsFor(activity);
    updateActivityBadge(activity);
    goToStep(2);
  }

  function showFieldsFor(activity) {
    document.querySelectorAll('[data-fields]').forEach((el) => (el.style.display = 'none'));
    document.querySelectorAll(`[data-fields="${activity}"]`).forEach((el) => (el.style.display = 'flex'));
    const isChild = activity === 'academie' || activity === 'stage' || activity === 'sejour';
    document.querySelectorAll('[data-fields="child"]').forEach((el) => (el.style.display = isChild ? 'flex' : 'none'));
    if (activity === 'sejour') updateSejourChildTitle();
    else {
      const childTitle = document.querySelector('[data-child-title]');
      if (childTitle) childTitle.textContent = "Informations de l'enfant";
    }
    if (activity === 'academie') { updateAcademieJourVisibility(); applyAcademieAgeRestriction(); }
  }

  // Tranche d'âge du séjour actuellement sélectionné (dès 12 ans pour le
  // SAFA Trip à Rabat) — affichée à titre indicatif à côté du menu de
  // session. Dérivée de SEJOUR_SESSIONS plutôt que codée en dur ici, pour
  // qu'un futur séjour avec une autre tranche d'âge n'ait qu'un seul endroit
  // à mettre à jour.
  function updateSejourChildTitle() {
    const form = document.getElementById('inscription-form');
    const childTitle = document.querySelector('[data-child-title]');
    if (!form || !childTitle) return;
    const session = currentSejourSession(form);
    childTitle.textContent = `Le jeune participant (${session.ageHint})`;
  }

  function updateAcademieJourVisibility() {
    const form = document.getElementById('inscription-form');
    const formule = form.querySelector('[name="academie_formule"]').value;
    const jourField = form.querySelector('[data-academie-jour]');
    if (jourField) jourField.style.display = /^2 /.test(formule) ? 'none' : 'flex';
  }

  function updateActivityBadge(activity) {
    const badge = document.querySelector('[data-activity-badge]');
    if (badge) badge.textContent = LABELS[activity] || '';
  }

  function goToStep(step) {
    state.step = step;
    document.querySelectorAll('[data-step]').forEach((el) => {
      const match = el.getAttribute('data-step') === String(step);
      el.style.display = match ? '' : 'none';
    });
    document.querySelectorAll('[data-step-indicator]').forEach((el) => {
      const n = parseInt(el.getAttribute('data-step-indicator'), 10);
      el.classList.toggle('is-active', n === step);
      el.classList.toggle('is-done', n < step);
    });
    const fill = document.querySelector('[data-stepper-fill]');
    if (fill) fill.style.width = step === 1 ? '33%' : step === 2 ? '66%' : '100%';
    window.scrollTo(0, 0);
  }

  function getFormData() {
    const form = document.getElementById('inscription-form');
    return Object.fromEntries(new FormData(form).entries());
  }

  function computePrice(activity, data) {
    if (activity === 'academie') {
      const cat = data.academie_categorie || '';
      const formule = data.academie_formule || '';
      if (/spécifique|gardien/i.test(cat)) return { price: 'dès 10 €', note: 'par séance réservée' };
      if (/^2 /.test(formule)) return { price: '390 €', note: '2 séances / semaine — saison complète · -10% dès le 2e enfant' };
      return { price: '290 €', note: '1 séance / semaine — saison complète · -10% dès le 2e enfant' };
    }
    if (activity === 'anniv') {
      const n = parseInt(data.anniv_count, 10);
      if (n && n >= 10) return { price: (n * 15) + ' €', note: n + ' enfants × 15 €' };
      return { price: '150 €', note: '10 enfants minimum × 15 €' };
    }
    if (activity === 'stage') {
      const slug = STAGE_WEEK_SLUGS[data.stage_semaine] || 'petits-lutins';
      const week = STAGE_WEEKS[slug] || STAGE_WEEKS['petits-lutins'];
      const band = bandForLabel(week, data.stage_age);
      return { price: band.price, note: band.range + ', garderie incluse · -10% dès le 2e enfant' };
    }
    if (activity === 'sejour') {
      const slug = SEJOUR_SESSION_SLUGS[data.sejour_session] || 'rabat-maroc';
      const session = SEJOUR_SESSIONS[slug] || SEJOUR_SESSIONS['rabat-maroc'];
      return { price: session.price, note: session.note };
    }
    return { price: '—', note: '' };
  }

  function recapOption(activity, data) {
    if (activity === 'anniv') {
      const formule = data.anniv_formule || '—';
      return data.anniv_date ? formule + ' · ' + data.anniv_date : formule;
    }
    if (activity === 'academie') {
      const cat = data.academie_categorie || '—';
      const formule = data.academie_formule || '';
      const jour = /^2 /.test(formule) ? '' : ' · ' + (data.academie_jour || '');
      return cat + ' · ' + formule + jour;
    }
    if (activity === 'stage') return data.stage_semaine || '—';
    if (activity === 'sejour') return data.sejour_session || '—';
    return '—';
  }

  function childFullName(data) {
    return [data.child_prenom, data.child_nom].filter(Boolean).join(' ');
  }

  function recapParticipant(activity, data) {
    const name = childFullName(data);
    if (name) return name;
    if (activity === 'anniv') return data.anniv_count ? data.anniv_count + ' enfants' : 'À préciser';
    return 'À préciser';
  }

  function fillRecap() {
    const data = getFormData();
    const activity = state.activity;
    const p = computePrice(activity, data);
    setText('[data-recap="activite"]', LABELS[activity] || '—');
    setText('[data-recap="option"]', recapOption(activity, data));
    setText('[data-recap="participant"]', recapParticipant(activity, data));
    setText('[data-recap="responsable"]', data.parent_nom || 'À préciser');
    setText('[data-recap="price"]', p.price);
    setText('[data-recap="price-note"]', p.note);
  }

  function setText(sel, text) {
    const el = document.querySelector(sel);
    if (el) el.textContent = text;
  }

  async function submitInscription() {
    const data = getFormData();
    const activity = state.activity;
    const p = computePrice(activity, data);
    const status = document.getElementById('inscription-status');
    const btn = document.getElementById('send-request');

    setStatus(status, '', false, false);
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = 'Envoi…';

    const payload = Object.assign({}, data, {
      activite: activity,
      activite_label: LABELS[activity],
      recap_option: recapOption(activity, data),
      recap_participant: recapParticipant(activity, data),
      montant: p.price,
      montant_note: p.note,
    });
    if (activity === 'stage') {
      payload.stage_semaine_label = data.stage_semaine;
      payload.stage_semaine_slug = STAGE_WEEK_SLUGS[data.stage_semaine] || null;
      const slug = payload.stage_semaine_slug || 'petits-lutins';
      const week = STAGE_WEEKS[slug] || STAGE_WEEKS['petits-lutins'];
      payload.stage_age_band = bandForLabel(week, data.stage_age).id;
    }
    if (activity === 'sejour') {
      payload.sejour_session_slug = SEJOUR_SESSION_SLUGS[data.sejour_session] || 'rabat-maroc';
    }

    try {
      const res = await fetch('/api/inscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('request failed');
      const result = await res.json().catch(() => ({}));

      setText('[data-done="email"]', data.parent_email || 'vous');
      setText('[data-done="activite"]', LABELS[activity] || '—');
      setText('[data-done="option"]', recapOption(activity, data));
      // Préférer le montant renvoyé par le serveur (seule source fiable —
      // notamment avec le tarif famille -10%, inconnu du navigateur) ; ne
      // retomber sur l'estimation client que si le paiement n'est pas
      // configuré (result.payment est alors null).
      const finalPrice = result.payment ? (result.payment.amount || p.price) : p.price;
      setText('[data-done="price"]', finalPrice);
      showPayment(result.payment, data);
      trackInscription(activity, result.payment);
      goToStep('done');
    } catch (err) {
      setStatus(status, "Une erreur est survenue lors de l'envoi. Réessayez, ou appelez-nous au 0477 / 99.58.33.", false, true);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  // Bloc paiement de l'écran de confirmation (QR code EPC + communication
  // structurée). Si le serveur ne renvoie rien (IBAN non configuré), on garde
  // le message d'origine.
  function showPayment(pay, data) {
    const box = document.querySelector('[data-payment]');
    if (!box) return;
    if (!pay) { box.style.display = 'none'; return; }
    setText('[data-pay="beneficiary"]', pay.beneficiary);
    setText('[data-pay="iban"]', pay.iban);
    setText('[data-pay="amount"]', pay.amount || 'communiqué par l\'équipe');
    setText('[data-pay="reference"]', pay.reference);
    const img = document.querySelector('[data-pay="qr"]');
    const hint = document.querySelector('[data-pay="qr-hint"]');
    if (img) { img.src = pay.qr || ''; img.style.display = pay.qr ? '' : 'none'; }
    if (hint) hint.style.display = pay.qr ? '' : 'none';
    const intro = document.querySelector('[data-done-intro]');
    if (intro) {
      intro.innerHTML = 'Votre demande a été enregistrée. Pour réserver définitivement la place, effectuez le virement ci-dessous. Dès réception, l\'équipe Fun4Kids vous confirme l\'inscription par e-mail.';
    }
    const copyBtn = document.querySelector('[data-pay-copy]');
    if (copyBtn) {
      copyBtn.onclick = () => {
        if (navigator.clipboard) navigator.clipboard.writeText(pay.reference).then(() => { copyBtn.textContent = 'Copié ✓'; });
      };
    }
    box.style.display = 'flex';
  }

  // Événement Google Analytics (uniquement si le visiteur a accepté les cookies).
  function trackInscription(activity, pay) {
    if (typeof window.gtag !== 'function') return;
    const params = { activite: activity, currency: 'EUR' };
    if (pay && pay.amountCents != null) params.value = pay.amountCents / 100;
    window.gtag('event', 'generate_lead', params);
  }

  function setStatus(el, text, ok, visible) {
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-success', ok);
    el.classList.toggle('is-error', !ok && visible);
    el.classList.toggle('is-visible', visible);
  }
})();
