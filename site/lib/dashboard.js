// Agrège inscriptions-log.csv (le journal complet, une ligne par inscription
// avec son payload JSON) en chiffres clés pour le panneau admin — pour que
// l'équipe voie le nombre d'enfants par semaine de stage, par catégorie
// d'académie, etc. sans avoir à ouvrir/télécharger un fichier Excel.

const csv = require('./csv');

const ACTIVITY_LABELS = { academie: 'Académie', anniv: 'Anniversaire', stage: 'Stage', sejour: 'Séjour' };

function childName(payload) {
  const name = [payload.child_prenom, payload.child_nom].filter(Boolean).join(' ').trim();
  return name || payload.recap_participant || '—';
}

function recapOption(activite, payload) {
  if (payload.recap_option) return payload.recap_option;
  if (activite === 'stage') return payload.stage_semaine_label || payload.stage_semaine || '';
  if (activite === 'academie') return payload.academie_categorie || '';
  if (activite === 'anniv') return payload.anniv_formule || '';
  if (activite === 'sejour') return payload.sejour_session || '';
  return '';
}

async function buildDashboard(dataDir) {
  const rows = await csv.readRows(dataDir, 'inscriptions-log');
  const entries = rows
    .map((r) => {
      let payload = {};
      try { payload = JSON.parse(r.payload); } catch (err) { /* ligne corrompue, ignorée */ }
      return { timestamp: r.timestamp, activite: r.activite, payload };
    })
    .filter((e) => e.activite);

  const totals = { academie: 0, anniv: 0, stage: 0, sejour: 0 };
  let anniversaireEnfants = 0;
  const stageByWeek = {}; // slug -> { label, count }
  const academieByCategorie = {}; // catégorie -> count

  entries.forEach(({ activite, payload }) => {
    if (totals[activite] != null) totals[activite] += 1;

    if (activite === 'anniv') {
      const n = parseInt(payload.anniv_count, 10);
      if (n > 0) anniversaireEnfants += n;
    }
    if (activite === 'stage') {
      const slug = payload.stage_semaine_slug || 'autre';
      const label = payload.stage_semaine_label || payload.stage_semaine || slug;
      if (!stageByWeek[slug]) stageByWeek[slug] = { label, count: 0 };
      stageByWeek[slug].count += 1;
    }
    if (activite === 'academie') {
      const cat = payload.academie_categorie || 'Non précisé';
      academieByCategorie[cat] = (academieByCategorie[cat] || 0) + 1;
    }
  });

  const recent = entries
    .slice()
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, 8)
    .map(({ timestamp, activite, payload }) => ({
      timestamp,
      activite,
      label: ACTIVITY_LABELS[activite] || activite,
      participant: childName(payload),
      option: recapOption(activite, payload),
    }));

  return {
    total: totals.academie + totals.anniv + totals.stage + totals.sejour,
    totals,
    anniversaireEnfants,
    stageByWeek: Object.entries(stageByWeek)
      .map(([slug, v]) => ({ slug, label: v.label, count: v.count }))
      .sort((a, b) => b.count - a.count),
    academieByCategorie: Object.entries(academieByCategorie)
      .map(([categorie, count]) => ({ categorie, count }))
      .sort((a, b) => b.count - a.count),
    recent,
  };
}

module.exports = { buildDashboard };
