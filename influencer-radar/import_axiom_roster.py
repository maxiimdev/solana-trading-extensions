"""Convert an owner-supplied Axiom wallet JSON list into the Radar roster."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import unicodedata
from pathlib import Path


BASE58_ADDRESS = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")


def roster_csv(source: Path) -> tuple[str, int, int]:
    rows = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(rows, list) or not rows:
        raise ValueError("EXPECTED_NONEMPTY_AXIOM_ARRAY")
    seen_wallets: set[str] = set()
    names: dict[str, tuple[str, str]] = {}
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(("wallet", "identity", "label"))
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("INVALID_AXIOM_ROW")
        wallet = row.get("trackedWalletAddress")
        name = row.get("name")
        if not isinstance(wallet, str) or not BASE58_ADDRESS.fullmatch(wallet):
            raise ValueError("INVALID_WALLET_ADDRESS")
        if wallet in seen_wallets:
            raise ValueError("DUPLICATE_WALLET_ADDRESS")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("MISSING_IDENTITY_NAME")
        seen_wallets.add(wallet)
        label = " ".join(unicodedata.normalize("NFKC", name).split())
        key = label.casefold()
        if key not in names:
            names[key] = ("axiom_" + hashlib.sha256(key.encode()).hexdigest()[:16], label)
        identity, display = names[key]
        writer.writerow((wallet, identity, display))
    return output.getvalue(), len(seen_wallets), len(names)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("outputs", nargs="+", type=Path)
    args = parser.parse_args()
    data, wallets, identities = roster_csv(args.source)
    for destination in args.outputs:
        destination.write_text(data, encoding="utf-8")
    print(json.dumps({"wallets": wallets, "identities": identities,
                      "sha256": hashlib.sha256(data.encode()).hexdigest()}))


if __name__ == "__main__":
    main()
