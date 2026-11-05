# Minuet privacy policy (DRAFT, not yet reviewed by a lawyer)

Last updated: [DATE]

This draft describes how the Minuet desktop app handles data as built today. Have it reviewed before you publish it or invite outside users.

## What stays on your computer

- **Audio** from your microphone and your computer's speakers is processed on your computer to make a transcript. Minuet does not keep the audio after transcription unless you turn on recording saves in Settings.
- **Transcripts and notes** are stored in a local database on your computer.
- **Transcription** runs locally with the model you download (Whisper or Parakeet).

## What can leave your computer

- **AI summaries:** if you choose a cloud AI provider (for example Claude, OpenAI, Groq or OpenRouter) and enter your own API key, the text of the transcript and your notes is sent to that provider to generate the summary, under that provider's terms. Local models (llama-helper, Ollama) keep this on your computer.
- **Model downloads:** Minuet downloads model files from Hugging Face the first time you pick a model.
- **Analytics:** none. Minuet does not send usage analytics.
- **Updates:** this version does not check for updates automatically.

## Consent

Laws in some places (including California and other all-party consent states) require everyone on a call to agree before it is recorded or transcribed. You are responsible for telling participants and getting any consent the law requires.

## Training

Minuet does not use your meetings to train AI models.

## Contact

yash@studiko.app
