const resumeEl = document.getElementById('resume');
const jdEl = document.getElementById('jd');
const runBtn = document.getElementById('runBtn');
const errBox = document.getElementById('errBox');
const loading = document.getElementById('loading');
const loadingText = document.getElementById('loadingText');
const fileStatus = document.getElementById('fileStatus');

document.getElementById('resumeFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  fileStatus.textContent = 'Reading ' + file.name + '...';
  fileStatus.className = 'filehint';

  const formData = new FormData();
  formData.append('file', file);

  try {
    const res = await fetch('/api/extract', { method: 'POST', body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to read file.');
    resumeEl.value = data.text;
    fileStatus.textContent = 'Loaded ' + file.name + ' (' + data.text.length + ' characters)';
    fileStatus.className = 'filehint ok';
  } catch (err) {
    fileStatus.textContent = err.message;
    fileStatus.className = 'filehint err';
  }
});

const downloadBtn = document.getElementById('downloadBtn');
const downloadErr = document.getElementById('downloadErr');
let lastResume = '';
let lastJD = '';
const confirmedSkills = new Set();

runBtn.addEventListener('click', async () => {
  const resume = resumeEl.value.trim();
  const jobDescription = jdEl.value.trim();
  errBox.style.display = 'none';

  if (!resume || !jobDescription) {
    errBox.textContent = 'Add both your resume and the job description first.';
    errBox.style.display = 'block';
    return;
  }

  lastResume = resume;
  lastJD = jobDescription;

  document.getElementById('results').style.display = 'none';
  loading.classList.add('on');
  runBtn.disabled = true;
  loadingText.textContent = 'Comparing resume against the job description...';

  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resume, jobDescription })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Analysis failed.');
    renderResults(data);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.style.display = 'block';
  } finally {
    loading.classList.remove('on');
    runBtn.disabled = false;
  }
});

downloadBtn.addEventListener('click', async () => {
  downloadErr.style.display = 'none';
  downloadBtn.disabled = true;
  const originalLabel = downloadBtn.textContent;
  downloadBtn.textContent = 'Building resume...';

  try {
    const res = await fetch('/api/generate-resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resume: lastResume, jobDescription: lastJD, confirmedSkills: Array.from(confirmedSkills) })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Could not generate the resume file.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'optimized-resume.docx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    downloadErr.textContent = err.message;
    downloadErr.style.display = 'block';
  } finally {
    downloadBtn.disabled = false;
    downloadBtn.textContent = originalLabel;
  }
});

function renderSuggestionChips(containerId, items) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = '';
  (items || []).forEach(s => {
    const c = document.createElement('span');
    c.className = 'chip suggestion';
    c.textContent = s;
    c.title = 'Click if you\'ve genuinely earned/built this — it will be added to your optimized resume';
    c.addEventListener('click', () => {
      if (confirmedSkills.has(s)) {
        confirmedSkills.delete(s);
        c.classList.remove('selected');
      } else {
        confirmedSkills.add(s);
        c.classList.add('selected');
      }
    });
    box.appendChild(c);
  });
}

function renderResults(r) {
  const score = Math.max(0, Math.min(100, Math.round(r.ats_score)));
  document.getElementById('scoreNum').textContent = score;
  document.getElementById('scoreHeadline').textContent = r.headline || '';
  document.getElementById('scoreSummary').textContent = r.summary || '';

  const circumference = 326.7;
  const offset = circumference - (score / 100) * circumference;
  const arc = document.getElementById('scoreArc');
  arc.style.transition = 'stroke-dashoffset 1s ease';
  arc.setAttribute('stroke-dashoffset', offset);
  arc.setAttribute('stroke', score >= 75 ? 'var(--teal)' : score >= 50 ? 'var(--amber)' : 'var(--red)');

  const priorityBlock = document.getElementById('priorityBlock');
  if (r.top_priority_fix) {
    document.getElementById('priorityText').textContent = r.top_priority_fix;
    priorityBlock.style.display = 'block';
  } else {
    priorityBlock.style.display = 'none';
  }

  const missingBox = document.getElementById('missingChips');
  missingBox.innerHTML = '';
  confirmedSkills.clear();
  const chipEls = [];
  (r.missing_skills || []).forEach(s => {
    const c = document.createElement('span');
    c.className = 'chip missing';
    c.textContent = s;
    c.title = 'Click if you genuinely have this skill — it will be added to your optimized resume';
    c.addEventListener('click', () => {
      if (confirmedSkills.has(s)) {
        confirmedSkills.delete(s);
        c.classList.remove('selected');
      } else {
        confirmedSkills.add(s);
        c.classList.add('selected');
      }
    });
    chipEls.push({ chip: c, skill: s });
    missingBox.appendChild(c);
  });

  const selectAllBtn = document.getElementById('selectAllBtn');
  if (selectAllBtn) {
    selectAllBtn.textContent = 'Select all';
    selectAllBtn.onclick = () => {
      const allSelected = confirmedSkills.size === chipEls.length && chipEls.length > 0;
      chipEls.forEach(({ chip, skill }) => {
        if (allSelected) {
          confirmedSkills.delete(skill);
          chip.classList.remove('selected');
        } else {
          confirmedSkills.add(skill);
          chip.classList.add('selected');
        }
      });
      selectAllBtn.textContent = allSelected ? 'Select all' : 'Deselect all';
    };
  }

  renderSuggestionChips('certChips', r.suggested_certifications);
  renderSuggestionChips('projectChips', r.suggested_projects);

  const matchedBox = document.getElementById('matchedChips');
  matchedBox.innerHTML = '';
  (r.matched_skills || []).forEach(s => {
    const c = document.createElement('span');
    c.className = 'chip matched';
    c.textContent = s;
    matchedBox.appendChild(c);
  });

  const suggBox = document.getElementById('suggestions');
  suggBox.innerHTML = '';
  (r.suggestions || []).forEach(s => {
    const div = document.createElement('div');
    div.className = 'sugg';
    const before = document.createElement('div');
    before.className = 'before';
    before.textContent = s.before || '';
    const after = document.createElement('div');
    after.className = 'after';
    after.textContent = s.after || '';
    const why = document.createElement('div');
    why.className = 'why';
    why.textContent = s.why || '';
    div.appendChild(before);
    div.appendChild(after);
    div.appendChild(why);
    suggBox.appendChild(div);
  });

  document.getElementById('results').style.display = 'block';
}
