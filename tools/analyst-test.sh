#!/usr/bin/env bash
# Run one Analyst test class in the SDK 8 container (the host's App Control can block freshly built
# DLLs). Usage: tools/analyst-test.sh <Namespace.Class>   e.g. BaseApi.Tests.Analyst.ReadingLedgerTests
# Exits with the test run's exit code.
set -euo pipefail
FILTER=${1:?usage: analyst-test.sh <FilterClass>}
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1

tar --exclude=bin --exclude=obj --exclude=node_modules -cf - \
    src nugets vendor tools kibana global.json Directory.Build.props Directory.Packages.props \
    NuGet.config SK_P.sln .config .editorconfig \
  | docker run --rm -i -e FILTER="$FILTER" mcr.microsoft.com/dotnet/sdk:8.0-bookworm-slim \
      bash -o pipefail -c '
        mkdir /w && tar -xf - -C /w && cd /w/src/tests/BaseApi.Tests &&
        dotnet build -c Debug --nologo -v q &&
        dotnet bin/Debug/net8.0/BaseApi.Tests.dll --filter-class "$FILTER"'
