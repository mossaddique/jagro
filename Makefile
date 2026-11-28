.PHONY: test accept check fixture serve eval visits
test:
	node --test tests/*.test.ts
accept:
	python3 scripts/accept.py
check:
	bash scripts/check_copy.sh
	python3 scripts/check_design.py design/tokens.css
	node --test tests/*.test.ts
	python3 scripts/accept.py
fixture:
	node packages/cli/src/index.ts fill --visit fixtures/visits/v01 --offline --out out/v01.filled.json
	node packages/cli/src/index.ts report --in out/v01.filled.json --out out/v01.report.html
serve:
	node packages/web/src/server.ts
visits:
	python3 evals/make_visits.py
eval: visits
	node packages/cli/src/index.ts eval --visits evals/visits --out evals/report.json
