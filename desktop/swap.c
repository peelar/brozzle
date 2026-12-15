// Both bundles must be on the same volume. A failed swap leaves the installed app intact.
#include <stdio.h>
int main(int argc, char **argv) {
	if (argc != 3) return 2;
	if (renamex_np(argv[1], argv[2], RENAME_SWAP)) {
		perror("Could not exchange app bundles");
		return 1;
	}
	return 0;
}
