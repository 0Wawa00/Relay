import argparse
from importlib.metadata import version


def main() -> None:
    parser = argparse.ArgumentParser(prog="relayd")
    parser.add_argument(
        "--version", action="version", version=f"relayd {version('relayd')}"
    )
    parser.parse_args()
    parser.print_help()


if __name__ == "__main__":
    main()
