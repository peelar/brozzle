// One utterance per process. Only 16 kHz mono float samples come in on stdin.
#include <stdio.h>
#include <math.h>
#include "transcribe.h"

static float samples[16000 * 121];

int main(int argc, char **argv) {
	if (argc != 2) return 1;
	size_t n = fread(samples, sizeof(float), 16000 * 121, stdin);
	if (!n || !feof(stdin)) return 1;
	for (size_t i = 0; i < n; i++) {
		if (!isfinite(samples[i]) || fabsf(samples[i]) > 2) return 1;
	}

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
	    transcribe_session_init(model, &options, &session) != TRANSCRIBE_OK ||
	    transcribe_run(session, samples, (int)n, &run) != TRANSCRIBE_OK ||
	    transcribe_was_truncated(session)) return 1;
	const char *text = transcribe_full_text(session);
	if (text) puts(text);
	transcribe_session_free(session);
	transcribe_model_free(model);
	return 0;
}
