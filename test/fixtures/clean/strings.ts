// Arabic UI strings, all of them stored the way a renderer wants them.
export const greeting = "مرحبا بالعالم";
export const withMarks = "مُحَمَّد";
export const honorific = "محمد \uFDFA";           // single ligature character, intentional
export const kashida = "مـــرحبا";                  // three tatweel: decorative, allowed
export const arabicNumber = "١٢٣٤٥";
export const asciiNumber = "12345";
export const mixedScript = "Total: 42 ريال";
export const zwnj = "ب\u200Cب";                    // breaks a join that would happen: doing its job
export const zwj = "ب\u200Dب";                     // forces the join: doing its job
export const emoji = "👨\u200D👩\u200D👧";
export const phone = "+201050263342";
