# The image the c2w engine converts with `c2w --to-js`: python:alpine with bench.py as its
# command. The guest prints the BENCH lines and __END__ to its console, then powers off.
FROM python:3.14-alpine
COPY bench.py /bench.py
CMD ["sh", "-c", "python3 /bench.py 5; echo __END__"]
