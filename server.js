require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const mammoth = require('mammoth');
const pdfParse = require('pdf-parse');
const Groq = require('groq-sdk');
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require('docx');

const app = express();
const PORT = process.env.PORT || 3000;

if (!process.env.GROQ_API_KEY) {
  console.error('Missing GROQ_API_KEY. Copy .env.example to .env and add your key.');
  process.exit(1);
}

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// Model IDs are env-overridable since Groq retires/renames models periodically.
// Check https://console.groq.com/docs/models for current options if either default
// starts returning errors.
const TEXT_MODEL = process.env.GROQ_TEXT_MODEL || 'openai/gpt-oss-120b';
const VISION_MODEL = process.env.GROQ_VISION_MODEL || 'qwen/qwen3.6-27b';

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 } // 8MB
});

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp'];
const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

// ---------- File / screenshot extraction ----------
// Accepts .pdf, .docx, .txt, and image screenshots (.png/.jpg/.jpeg/.webp).
app.post('/api/extract', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

    const { originalname, buffer, mimetype } = req.file;
    const ext = originalname.split('.').pop().toLowerCase();
    let text = '';

    if (ext === 'pdf' || mimetype === 'application/pdf') {
      const parsed = await pdfParse(buffer);
      text = parsed.text;
    } else if (ext === 'docx') {
      const result = await mammoth.extractRawText({ buffer });
      text = result.value;
    } else if (ext === 'txt') {
      text = buffer.toString('utf-8');
    } else if (IMAGE_EXT.includes(ext)) {
      text = await extractTextFromImage(buffer, IMAGE_MIME[ext]);
    } else {
      return res.status(400).json({ error: 'Unsupported file type. Use .pdf, .docx, .txt, .png, .jpg, or .webp.' });
    }

    text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

    if (!text || text.length < 20) {
      return res.status(422).json({
        error: 'Could not extract readable text from this file. Try a clearer screenshot or paste the text manually.'
      });
    }

    res.json({ text });
  } catch (err) {
    console.error('Extraction error:', err);
    res.status(500).json({ error: 'Failed to read that file. Try a different format or paste the text manually.' });
  }
});

async function extractTextFromImage(buffer, mimeType) {
  const base64Image = buffer.toString('base64');
  const completion = await groq.chat.completions.create({
    model: VISION_MODEL,
    temperature: 0,
    max_tokens: 4000,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'This image is a screenshot of a resume. Transcribe every line of visible text exactly as it appears, preserving the original section order and line breaks as closely as possible. Output only the transcribed text — no commentary, no markdown, no summary.'
          },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Image}` } }
        ]
      }
    ]
  });
  return (completion.choices[0]?.message?.content || '').trim();
}

// ---------- Analysis ----------
app.post('/api/analyze', async (req, res) => {
  try {
    const { resume, jobDescription } = req.body;

    if (!resume || !resume.trim() || !jobDescription || !jobDescription.trim()) {
      return res.status(400).json({ error: 'Both resume and job description are required.' });
    }
    if (resume.length > 20000 || jobDescription.length > 20000) {
      return res.status(400).json({ error: 'Text is too long. Trim to under ~20,000 characters each.' });
    }

    const result = await runJsonCompletion(buildAnalysisPrompt(resume, jobDescription));
    result.ats_score = clamp(Math.round(Number(result.ats_score) || 0), 0, 100);
    res.json(result);
  } catch (err) {
    console.error('Analyze error:', err);
    res.status(500).json({ error: 'Analysis failed. Check your API key and connection, then try again.' });
  }
});

// ---------- Generate optimized resume (same structure, tailored content) ----------
app.post('/api/generate-resume', async (req, res) => {
  try {
    const { resume, jobDescription, confirmedSkills } = req.body;

    if (!resume || !resume.trim() || !jobDescription || !jobDescription.trim()) {
      return res.status(400).json({ error: 'Both resume and job description are required.' });
    }

    const structured = await runJsonCompletion(buildRewritePrompt(resume, jobDescription, confirmedSkills || []), 6000);
    const buffer = await buildDocx(structured);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', 'attachment; filename="optimized-resume.docx"');
    res.send(buffer);
  } catch (err) {
    console.error('Generate resume error:', err);
    res.status(500).json({ error: 'Could not generate the resume file. Try again.' });
  }
});

async function runJsonCompletion(prompt, maxTokens = 4000) {
  const completion = await groq.chat.completions.create({
    model: TEXT_MODEL,
    max_tokens: maxTokens,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: 'You output only valid JSON. No markdown fences, no commentary, no text before or after the JSON object.' },
      { role: 'user', content: prompt }
    ]
  });

  const raw = (completion.choices[0]?.message?.content || '').trim();
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

  try {
    return JSON.parse(cleaned);
  } catch (parseErr) {
    console.error('JSON parse failed. Raw output:', raw);
    throw new Error('malformed_json');
  }
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function buildAnalysisPrompt(resume, jobDescription) {
  return `You are a senior technical recruiter and ATS (Applicant Tracking System) specialist with 15 years of experience screening resumes for this exact type of role. You are evaluating a real candidate's real chances. Be rigorous, specific, and honest — do not inflate scores to be encouraging, and do not invent qualifications the candidate does not have.

## SCORING RUBRIC (weight your ats_score using this, not vibes)
- Keyword/skill overlap with the job description (40%): required technical skills, tools, certifications, methodologies explicitly named in the JD.
- Title and seniority alignment (15%): does the candidate's experience level match what's asked?
- Quantified, relevant achievements (20%): does the resume show measurable impact relevant to this role, not just duties?
- Domain/industry relevance (15%): same or adjacent industry, relevant context.
- ATS parseability (10%): standard section headers, no tables/graphics-only content, consistent formatting cues detectable in plain text.

Score bands: 85-100 = excellent match, likely to pass ATS and get a human look. 65-84 = decent match with real gaps to close. 40-64 = weak match, major gaps. Below 40 = poor fit for this specific role.

## RESUME
"""
${resume}
"""

## JOB DESCRIPTION
"""
${jobDescription}
"""

## TASK
1. First, extract the job description's hard requirements (must-haves) and preferred/nice-to-have qualifications as two separate explicit lists — do this before you judge anything, so your scoring is grounded in a concrete checklist rather than an impression.
2. Compare each requirement against what actually appears in the resume (do not assume unstated skills).
3. Score the match using the rubric above, weighting hard requirements more heavily than preferred ones within the "keyword/skill overlap" category.
4. List missing skills/keywords — things the JD wants that the resume doesn't demonstrate. Order by importance (most critical gap first).
5. List matched skills/keywords — things genuinely present in both, using the JD's own terminology where the resume supports it.
6. Rewrite 4-8 of the weakest or most generic lines from the resume into stronger, ATS-optimized versions that:
   - Incorporate exact keywords/phrasing from the JD where truthfully applicable
   - Lead with strong action verbs
   - Add quantification (numbers, percentages, scale) ONLY if it's a plausible tightening of something already implied in the original line — never fabricate a specific number that wasn't implied
   - Stay truthful to what the original line said happened
7. Suggest 3-5 realistic certifications the candidate could go earn (real, named, genuinely obtainable certifications relevant to this JD's gaps — not generic advice). These are things the candidate does NOT yet have; frame them as a roadmap, not a claim.
8. Suggest 3-5 realistic small projects the candidate could build or do, informed by skills they already show in the resume, that would directly demonstrate the JD's requirements they're currently missing. Keep each concrete and scoped to something doable in days, not months.

Return ONLY valid JSON (no markdown fences, no commentary before or after), exactly matching this shape:
{
  "hard_requirements": ["<requirement extracted from JD>", "..."],
  "preferred_requirements": ["<nice-to-have extracted from JD>", "..."],
  "ats_score": <integer 0-100>,
  "headline": "<4-8 word verdict>",
  "summary": "<3-4 sentences explaining the score, citing the biggest factor pulling it up or down>",
  "missing_skills": ["<most critical missing skill first>", "..."],
  "matched_skills": ["<skill present in both>", "..."],
  "suggestions": [
    {"before": "<line lifted/paraphrased closely from the actual resume>", "after": "<rewritten version>", "why": "<reason, under 12 words>"}
  ],
  "top_priority_fix": "<single most impactful thing to change first, one sentence>",
  "suggested_certifications": ["<real, named certification the candidate doesn't have yet — e.g. 'SHRM-CP (Society for Human Resource Management)'>", "..."],
  "suggested_projects": ["<concrete project idea, doable in days, tied to a real gap>", "..."]
}`;
}

function buildRewritePrompt(resume, jobDescription, confirmedSkills) {
  const confirmedBlock = confirmedSkills && confirmedSkills.length
    ? `\n## CANDIDATE-CONFIRMED ADDITIONS\nThe candidate has personally confirmed these are genuinely true — they may be skills, certifications they've actually earned, or projects they've actually built, even though they weren't in the original resume text:\n${confirmedSkills.map(s => `- ${s}`).join('\n')}\nPlace each in whichever existing section fits best: skills go in the skills section, certifications go in a certifications section (or a new small one if none exists), and projects get a short new entry under the projects section (or "entries" section closest to that). Do not invent details beyond what's listed — just state them plainly.\n`
    : '';

  return `You are an expert resume writer. Rewrite the resume below so it is tailored to the job description, while preserving the EXACT same section order and structure as the original (same headings, same number of jobs/entries, same overall layout). Do not add sections that were not in the original. Do not invent employers, dates, degrees, or achievements that are not supported by the original text.
${confirmedBlock}
Rules for the rewrite:
- Reuse exact keywords and phrasing from the job description wherever the candidate's real experience genuinely supports it — including transferable/adjacent skills, not just exact matches. If the resume shows something conceptually related to a JD requirement (e.g. documentation work relates to "record-keeping", group project work relates to "collaboration and communication"), reframe it using the JD's own terms.
- Don't limit yourself to light edits on a few weak lines — rewrite the summary/objective and every bullet so the whole resume reads like it was written for this job, while staying truthful.
- Expand the skills section: pull in every genuinely transferable skill or tool visible anywhere in the original resume (not just the ones already in a "skills" list), and phrase them using the job description's vocabulary.
- Strengthen bullets with strong action verbs and concrete, plausible detail — never fabricate specific numbers that aren't implied by the original.
- Do NOT invent tools, software, platforms, certifications, or credentials the candidate never mentioned anywhere in the original resume or the candidate-confirmed list above — only reframe what's genuinely there. This is the one hard line: everything else can be rewritten aggressively, but a claimed skill must trace back to something real in the source resume or the confirmed list.
- Keep every factual claim (employer, title, dates, degree) identical to the original resume.
- Keep the candidate's original name and contact info exactly as given.
- Write in plain, ATS-safe text: no emoji, no special symbols or icons, no tables. Use standard bullet-style phrasing (start bullets with an action verb, no trailing periods needed).

## ORIGINAL RESUME
"""
${resume}
"""

## JOB DESCRIPTION
"""
${jobDescription}
"""

Return ONLY valid JSON (no markdown fences, no commentary), exactly matching this shape:
{
  "name": "<candidate name as it appears in the original>",
  "contact": "<contact line — email / phone / location / links, as it appears in the original>",
  "sections": [
    {
      "heading": "<section heading, same wording/order as original, e.g. SUMMARY, EXPERIENCE, EDUCATION, SKILLS>",
      "type": "paragraph" | "entries" | "list",
      "paragraph": "<used only when type is paragraph>",
      "items": ["<used only when type is list, e.g. skills>"],
      "entries": [
        {
          "title": "<used only when type is entries, e.g. job title or degree>",
          "subtitle": "<company/school and dates, e.g. 'Acme Corp — Jan 2022 to Present'>",
          "bullets": ["<rewritten bullet 1>", "<rewritten bullet 2>"]
        }
      ]
    }
  ]
}
Preserve the original section count and order exactly. Use "paragraph" for prose sections like a summary, "entries" for experience/education/projects, and "list" for flat skill/tool lists.`;
}

// ---------- DOCX generation ----------
async function buildDocx(structured) {
  const children = [];

  if (structured.name) {
    children.push(new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [new TextRun({ text: structured.name, bold: true })]
    }));
  }
  if (structured.contact) {
    // Swap any middot/bullet separators for a plain pipe — safer for ATS parsers.
    const contactText = structured.contact.replace(/\s*[•·]\s*/g, '   |   ');
    children.push(new Paragraph({
      children: [new TextRun({ text: contactText, color: '4A5568', size: 20 })],
      spacing: { after: 240 }
    }));
  }

  for (const section of structured.sections || []) {
    children.push(new Paragraph({
      heading: HeadingLevel.HEADING_2,
      children: [new TextRun({ text: (section.heading || '').toUpperCase(), bold: true })],
      spacing: { before: 280, after: 120 },
      border: { bottom: { color: '3E7C59', space: 2, style: 'single', size: 6 } }
    }));

    if (section.type === 'paragraph' && section.paragraph) {
      children.push(new Paragraph({
        children: [new TextRun({ text: section.paragraph })],
        spacing: { after: 160 }
      }));
    } else if (section.type === 'list' && Array.isArray(section.items)) {
      // Real bulleted list items (grouped a few per line) instead of one long
      // run-on paragraph — reads cleaner and parses more reliably in ATS systems.
      const perLine = 3;
      for (let i = 0; i < section.items.length; i += perLine) {
        const lineItems = section.items.slice(i, i + perLine);
        children.push(new Paragraph({
          text: lineItems.join('   •   '),
          bullet: { level: 0 },
          spacing: { after: 40 }
        }));
      }
    } else if (section.type === 'entries' && Array.isArray(section.entries)) {
      for (const entry of section.entries) {
        if (entry.title) {
          children.push(new Paragraph({
            children: [new TextRun({ text: entry.title, bold: true })],
            spacing: { before: 160, after: 20 }
          }));
        }
        if (entry.subtitle) {
          children.push(new Paragraph({
            children: [new TextRun({ text: entry.subtitle, italics: true, color: '4A5568', size: 20 })],
            spacing: { after: 80 }
          }));
        }
        for (const bullet of entry.bullets || []) {
          children.push(new Paragraph({
            text: bullet,
            bullet: { level: 0 },
            spacing: { after: 60 }
          }));
        }
      }
    }
  }

  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 22 } },        // 11pt body — a standard ATS-safe font
        heading1: { run: { font: 'Calibri', size: 32, bold: true, color: '1C2430' } },
        heading2: { run: { font: 'Calibri', size: 24, bold: true, color: '1C2430' } },
        title: { run: { font: 'Calibri', size: 36, bold: true, color: '1C2430' } }
      }
    },
    sections: [{
      properties: {
        page: { margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } // 1 inch all sides
      },
      children
    }]
  });
  return Packer.toBuffer(doc);
}

app.listen(PORT, () => {
  console.log(`Resume Optimizer running at http://localhost:${PORT}`);
  console.log(`Text model: ${TEXT_MODEL} · Vision model: ${VISION_MODEL}`);
});
