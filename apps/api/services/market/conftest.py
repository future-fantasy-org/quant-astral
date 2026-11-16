"""pytest config for market service tests: akshare marker skipped by default."""
def pytest_addoption(parser):
    parser.addoption("--run-akshare", action="store_true", default=False,
                     help="run real-network akshare tests")


def pytest_configure(config):
    config.addinivalue_line("markers", "akshare: real akshare network tests")


def pytest_collection_modifyitems(config, items):
    if config.getoption("--run-akshare"):
        return
    skip = __import__("pytest").mark.skip(reason="need --run-akshare to hit real akshare")
    for item in items:
        if "akshare" in item.keywords:
            item.add_marker(skip)
