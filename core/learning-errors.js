// Learning's error messages in Spanish (core/learning.js and its modules), spread into core/errors.js's ERRORS_ES.
export const LEARNING_ERRORS_ES = {
  'Add at least one policy or quiz': 'Agrega al menos una política o un cuestionario',
  'Add at least one question': 'Agrega al menos una pregunta',
  'Give the checklist a name': 'Ponle nombre a la lista',
  'Give the policy a title': 'Ponle título a la política',
  'Pick 0 to 90 days to sign': 'Elige de 0 a 90 días para firmar',
  'Pick 1 to 120 days to finish': 'Elige de 1 a 120 días para terminar',
  'Pick a topic': 'Elige un tema',
  'Pick what the quiz is about': 'Elige de qué trata el cuestionario',
  'The policy has no text yet': 'La política todavía no tiene texto',
  'There’s nothing to make a quiz from yet': 'Todavía no hay nada con qué hacer un cuestionario',
  'Type your full name as it shows on your profile': 'Escribe tu nombre completo tal como aparece en tu perfil',
  'Write a message': 'Escribe un mensaje',
  'Checklist not found': 'No se encontró la lista',
  'Policy not found': 'No se encontró la política',
  'Quiz draft not found': 'No se encontró el borrador del cuestionario',
  'Version not found': 'No se encontró la versión',
  'The AI’s quiz couldn’t be read. Try again.': 'No se pudo leer el cuestionario de la IA. Inténtalo de nuevo.',
  'This needs the AI, which isn’t available here': 'Esto necesita la IA, que no está disponible aquí',
};
/** Messages with a number in them. */
export const LEARNING_PATTERNS_ES = [
  [/^Question (\d+) needs words, two answers and the right one marked$/, (m) => `La pregunta ${m[1]} necesita texto, dos respuestas y la correcta marcada`],
];
