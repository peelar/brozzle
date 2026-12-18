// Loads the model once and transcribes one utterance after another until stdin closes.
// A request is a native-endian uint32 sample count, then that many 16 kHz mono float samples.
// An answer is a native-endian int32 byte count, -1 for a failure, then the text.
#include <stdint.h>
#include <stdio.h>
#include <math.h>
#include "transcribe.h"

#define MAX_SAMPLES (16000 * 121)
static float samples[MAX_SAMPLES];

static int answer(const char *text) {
	int32_t size = -1;
	if (text) for (size = 0; text[size]; size++);
	return fwrite(&size, sizeof size, 1, stdout) == 1 && (size <= 0 || fwrite(text, 1, (size_t)size, stdout) == (size_t)size) && fflush(stdout) == 0;
}

int main(int argc, char **argv) {
	if (argc != 2) return 1;
	struct transcribe_model *model = NULL;
	struct transcribe_session *session = NULL;
	struct transcribe_model_load_params load;
	struct transcribe_session_params options;
	struct transcribe_run_params run;
	transcribe_model_load_params_init(&load);
	transcribe_session_params_init(&options);
	transcribe_run_params_init(&run);
	run.transcript_style = TRANSCRIBE_TRANSCRIPT_STYLE_CLEAN;
	if (transcribe_init_backends_default() != TRANSCRIBE_OK ||
	    transcribe_model_load_file(argv[1], &load, &model) != TRANSCRIBE_OK ||
	    transcribe_session_init(model, &options, &session) != TRANSCRIBE_OK) return 1;
	// The weights are mapped from disk. A second of silence reads them in while the person is still speaking.
	if (transcribe_run(session, samples, 16000, &run) != TRANSCRIBE_OK || !answer("")) return 1;

	uint32_t n;
	while (fread(&n, sizeof n, 1, stdin) == 1) {
		if (!n || n > MAX_SAMPLES || fread(samples, sizeof(float), n, stdin) != n) return 1;
		int valid = 1;
		for (uint32_t i = 0; i < n; i++) {
			if (!isfinite(samples[i]) || fabsf(samples[i]) > 2) valid = 0;
		}
		const char *text = NULL;
		if (valid && transcribe_run(session, samples, (int)n, &run) == TRANSCRIBE_OK && !transcribe_was_truncated(session)) {
			text = transcribe_full_text(session);
			if (!text) text = "";
		}
		if (!answer(text)) return 1;
	}
	transcribe_session_free(session);
	transcribe_model_free(model);
	return 0;
}
