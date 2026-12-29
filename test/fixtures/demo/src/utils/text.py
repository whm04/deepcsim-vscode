def slugify(text):
    words = text.lower().split()
    return "-".join(words)
