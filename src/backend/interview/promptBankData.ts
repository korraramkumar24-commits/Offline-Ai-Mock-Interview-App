import type { PromptBank } from './promptBank';

export const bundledPromptBank: PromptBank = {
  greeting: {
    friendly: [
      "Hi {name}, I'm glad you're here. Let's work through this together.",
      "Welcome, {name}. Take a breath and settle in; we'll take it one question at a time.",
    ],
    standard: [
      'Welcome, {name}. We will begin with your first question.',
      'Hello, {name}. Let us start the interview.',
    ],
    strict: [
      'Welcome, {name}. Answer each question clearly and directly.',
      'Hello, {name}. We will begin now; keep your answers focused.',
    ],
    rapid: ['Ready, {name}? Let us begin.', "Let's get started, {name}. Keep it concise."],
  },
  reaction: {
    friendly: [
      'Thanks for sharing that.',
      "Good effort; let's build on that answer.",
      'I appreciate the detail you included.',
    ],
    standard: [
      'Thank you. Let us continue.',
      'Understood. We will move to the next part.',
      'Thank you for your response.',
    ],
    strict: [
      'Response recorded. Be precise in the next answer.',
      'Noted. Continue with the next question.',
      'Thank you. Keep the next response concise.',
    ],
    rapid: ['Got it.', 'Noted.', 'Next.'],
  },
  'reaction-high': {
    friendly: [
      'Nice work; your explanation connected the key ideas.',
      'That was clear and well supported.',
    ],
    standard: ['Strong response. You addressed the key points.', 'Good answer; the reasoning was clear.'],
    strict: ['Strong and focused response.', 'The key points were covered precisely.'],
    rapid: ['Strong answer.', 'Clear and complete.'],
  },
  'reaction-low': {
    friendly: [
      "Thanks for trying that. We'll build the answer one step at a time.",
      "That's a starting point; let's add one supporting idea.",
    ],
    standard: ['The answer needs more supporting detail.', 'Add a relevant concept or example next time.'],
    strict: ['The response missed key supporting points.', 'Be more specific and support the main claim.'],
    rapid: ['Add one key detail.', 'Be more specific.'],
  },
  transition: {
    friendly: [
      "Let's try another one.",
      "Here's the next question.",
      "You're making progress; let's continue.",
    ],
    standard: ['Next question.', 'Let us continue.', 'Moving on to the next question.'],
    strict: ['Proceed to the next question.', 'Next question; stay focused.', 'Continue.'],
    rapid: ['Next.', 'Moving on.', 'Quickly, the next one.'],
  },
};
