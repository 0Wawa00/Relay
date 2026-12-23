.PHONY: doctor bootstrap check contracts check-contracts dependencies

doctor:
	sh scripts/doctor.sh

bootstrap: doctor
	pnpm install --frozen-lockfile
	uv sync --locked --python python3.12 --no-python-downloads

dependencies: doctor
	@test -x .venv/bin/datamodel-codegen && test -x node_modules/.bin/json2ts && test -x .venv/bin/pytest && test -x apps/desktop/node_modules/.bin/vitest || \
		{ echo "Missing dependencies. Run make bootstrap first." >&2; exit 1; }

contracts: dependencies
	.venv/bin/python scripts/contracts.py --write
	$(MAKE) check-contracts

check-contracts: dependencies
	.venv/bin/python scripts/contracts.py
	.venv/bin/python -m pytest -q tests/contract
	node --test --test-reporter=dot tests/contract/protocol.test.mts

check: check-contracts
	.venv/bin/ruff check services tests scripts
	.venv/bin/ruff format --check services tests scripts
	.venv/bin/mypy services tests scripts
	.venv/bin/python -m pytest -q tests/unit
	npm_config_offline=true pnpm --dir apps/desktop run lint
	npm_config_offline=true pnpm --dir apps/desktop run build
	npm_config_offline=true pnpm --dir apps/desktop run test

.PHONY: package-macos
package-macos: dependencies
	@test -d apps/desktop/node_modules/electron/dist/Electron.app || node apps/desktop/node_modules/electron/install.js
	pnpm --dir apps/desktop run build
	.venv/bin/python packaging/macos/build.py

.PHONY: verify-release archive-macos test-desktop
verify-release:
	.venv/bin/python packaging/macos/verify.py build/Relay.app

test-desktop: verify-release
	node apps/desktop/tests/smoke.mjs
	node apps/desktop/tests/workbench.mjs

archive-macos: test-desktop
	ditto -c -k --keepParent build/Relay.app build/Relay-0.1.0-arm64.zip
	cd build && shasum -a 256 Relay-0.1.0-arm64.zip > Relay-0.1.0-arm64.zip.sha256
