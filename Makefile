.PHONY: doctor bootstrap check

doctor:
	sh scripts/doctor.sh

bootstrap: doctor
	pnpm install --frozen-lockfile
	uv sync --locked --python python3.12 --no-python-downloads

check: doctor
	@test -x .venv/bin/pytest && test -x apps/desktop/node_modules/.bin/vitest || \
		{ echo "Missing dependencies. Run make bootstrap first." >&2; exit 1; }
	.venv/bin/ruff check services tests
	.venv/bin/ruff format --check services tests
	.venv/bin/mypy services tests
	.venv/bin/python -m pytest -q
	npm_config_offline=true pnpm --dir apps/desktop run lint
	npm_config_offline=true pnpm --dir apps/desktop run build
	npm_config_offline=true pnpm --dir apps/desktop run test
