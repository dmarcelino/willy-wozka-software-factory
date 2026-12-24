# Runs in a sandbox, before any agent does, with only the sites for installing open. Installs one tool, or sets one up.
# Usage: install-tool.py <what> <version> [more]. Started by src/sandbox/toolchain.ts, outside the worktree.
import base64, glob, hashlib, json, os, platform, re, shutil, subprocess, sys

HOME = os.environ["HOME"]
PLACE = os.path.join(HOME, ".wozka")
BIN = os.path.join(HOME, ".local", "bin")
MISE = os.path.join(PLACE, "mise", "bin", "mise")
ARM = platform.machine() in ("aarch64", "arm64")


def run(*command, **more):
    # The output is for the message when it fails. Nothing is asked.
    done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **more)
    if done.returncode != 0:
        sys.exit("%s ended with %s:\n%s" % (os.path.basename(command[0]), done.returncode, done.stdout.strip()[-1500:]))
    return done.stdout.strip()


def download(url, to):
    run("curl", "-fsSL", "-m", "600", "-o", to, url)


def link(program, name=None):
    if not os.access(program, os.X_OK):
        sys.exit("The installation left no program in %s" % program)
    path = os.path.join(BIN, name or os.path.basename(program))
    if os.path.lexists(path):
        os.remove(path)
    os.symlink(program, path)


def link_all(folder):
    for program in sorted(glob.glob(os.path.join(folder, "*"))):
        if os.access(program, os.X_OK) and not os.path.isdir(program):
            link(program)


def fresh(name):
    folder = os.path.join(PLACE, name)
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    return folder


def mise(tool):
    # With an empty configuration of its own: one in a repo could run commands.
    env = {k: v for k, v in os.environ.items() if not k.startswith("MISE_") and k not in ("GH_TOKEN", "GITHUB_TOKEN")}
    env.update(MISE_YES="1", MISE_CONFIG_DIR=fresh("mise-config"), MISE_DATA_DIR=os.path.join(PLACE, "mise-data"))
    run(MISE, "install", tool, env=env, cwd=fresh("empty"))
    return run(MISE, "where", tool, env=env, cwd=os.path.join(PLACE, "empty"))


def install_mise(version, arm, x64):
    archive = os.path.join(PLACE, "mise.tar.gz")
    download("https://mise.jdx.dev/v%s/mise-v%s-linux-%s.tar.gz" % (version, version, "arm64" if ARM else "x64"), archive)
    with open(archive, "rb") as file:
        found = hashlib.sha256(file.read()).hexdigest()
    if found != (arm if ARM else x64):
        sys.exit("The download of mise has the SHA-256 %s, and not the one of the factory's release" % found)
    shutil.rmtree(os.path.join(PLACE, "mise"), ignore_errors=True)
    run("tar", "-xzf", archive, "-C", PLACE)
    os.remove(archive)


def install_node(version):
    link_all(os.path.join(mise("node@" + version), "bin"))


def npm(package):
    # npm compares what it downloads with the registry. The credentials of nobody are there yet.
    run(os.path.join(BIN, "npm"), "install", "--global", "--no-audit", "--no-fund", "--no-update-notifier", package, cwd=fresh("empty"))


def install_yarn(version):
    # From version 2 on, Yarn has another name on npm.
    npm(("yarn@" if version.split(".")[0] in ("0", "1") else "@yarnpkg/cli-dist@") + version)


def install_uv(version):
    folder = fresh("uv")
    wanted = "uv" if version == "latest" else "uv==" + version + ("" if version.count(".") == 2 else ".*")
    run("/usr/bin/python3", "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--break-system-packages", "--target", folder, wanted, cwd=PLACE)
    link_all(os.path.join(folder, "bin"))


def install_python(version):
    uv = os.path.join(BIN, "uv")
    run(uv, "python", "install", "--no-config", "--no-bin", version, cwd=fresh("empty"))
    program = run(uv, "python", "find", "--no-config", "--managed-python", version, cwd=os.path.join(PLACE, "empty"))
    for name in ("python", "python3", "python" + ".".join(run(program, "-V").split()[1].split(".")[:2])):
        link(program, name)


def numbers(text):
    return [int(part) for part in re.findall(r"\d+", text)]


def java_build(maker, version):
    # mise knows the builds by the numbers of their makers, and repos ask for the version of Java.
    listing = os.path.join(PLACE, "java.json")
    download("https://mise-java.jdx.dev/jvm/ga/linux/%s.json" % ("aarch64" if ARM else "x86_64"), listing)
    with open(listing) as file:
        builds = json.load(file)
    wanted = numbers(version)
    fitting = [b for b in builds if b["vendor"] == maker and b["image_type"] == "jdk" and not b["features"]
               and b["file_type"] == "tar.gz" and numbers(b["java_version"])[:len(wanted)] == wanted]
    if not fitting:
        sys.exit("There is no build of it for this processor from %s" % maker)
    return max(fitting, key=lambda b: (numbers(b["java_version"]), numbers(b["version"])))["version"]


def install_java(version):
    maker, number = version.split("-", 1)
    folder = mise("java@%s-%s" % (maker, java_build(maker, number)))
    home = os.path.join(PLACE, "java")
    if os.path.lexists(home):
        os.remove(home)
    os.symlink(folder, home)
    link_all(os.path.join(home, "bin"))
    # Java has its own list of certificates, and Maven does not look at the proxy of the system.
    certificate = os.path.join(PLACE, "sbx-proxy.pem")
    with open(certificate, "wb") as file:
        file.write(base64.b64decode(os.environ["PROXY_CA_CERT_B64"]))
    stores = [os.path.join(home, *place, "lib", "security", "cacerts") for place in ([], ["jre"])]
    store = next(path for path in stores if os.path.exists(path))
    run(os.path.join(home, "bin", "keytool"), "-importcert", "-noprompt", "-trustcacerts", "-keystore", store, "-storepass", "changeit", "-alias", "sbx-proxy", "-file", certificate)
    host, port = re.match(r"https?://([^:/]+):(\d+)", os.environ["HTTPS_PROXY"]).groups()
    os.makedirs(os.path.join(HOME, ".m2"), exist_ok=True)
    proxy = "<proxy><id>%s</id><active>true</active><protocol>%s</protocol><host>%s</host><port>%s</port></proxy>"
    with open(os.path.join(HOME, ".m2", "settings.xml"), "w") as file:
        file.write("<settings><proxies>%s</proxies></settings>\n" % "".join(proxy % (name, name, host, port) for name in ("http", "https")))


def install_maven(version):
    folder = mise("maven@" + version)
    # Depending on the version of mise, the archive has a folder of its own in it.
    inside = glob.glob(os.path.join(folder, "apache-maven-*"))
    link(os.path.join(inside[0] if inside else folder, "bin", "mvn"))


def install_gradle(version, archive):
    # The factory downloaded it and compared it with what Gradle publishes.
    folder = fresh("gradle")
    run("/usr/bin/unzip", "-q", archive, "-d", folder)
    link(os.path.join(folder, "gradle-" + version, "bin", "gradle"))


def install_codex(version, arm, x64):
    # The registry's own checksum in its own form, as the factory's release has it. The package holds the whole program, and needs no Node.
    archive = os.path.join(PLACE, "codex.tgz")
    download("https://registry.npmjs.org/@openai/codex/-/codex-%s-linux-%s.tgz" % (version, "arm64" if ARM else "x64"), archive)
    with open(archive, "rb") as file:
        found = "sha512-" + base64.b64encode(hashlib.sha512(file.read()).digest()).decode()
    if found != (arm if ARM else x64):
        os.remove(archive)
        sys.exit("The download of Codex has the checksum %s, and not %s, the one of the factory's release" % (found, arm if ARM else x64))
    folder = fresh("codex")
    # Without `package/vendor/<system>`: its files are then at the same place on both processors.
    run("tar", "-xzf", archive, "-C", folder, "--strip-components=3")
    os.remove(archive)
    if not os.access(os.path.join(folder, "bin", "codex"), os.X_OK):
        sys.exit("The package has no program for this processor")


os.makedirs(PLACE, exist_ok=True)
os.makedirs(BIN, exist_ok=True)
what, *arguments = sys.argv[1:]
if what in ("pnpm", "bun"):
    npm("%s@%s" % (what, *arguments))
elif what == "openspec":
    # With npm and not with mise, whose npm backend checks a signature with a site that stays closed.
    npm("@fission-ai/openspec@%s" % tuple(arguments))
else:
    {"mise": install_mise, "node": install_node, "yarn": install_yarn, "uv": install_uv, "python": install_python,
     "java": install_java, "maven": install_maven, "gradle": install_gradle, "codex": install_codex}[what](*arguments)
