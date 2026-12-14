"""Fail-closed network guard, loaded only by the local M2 check runner."""
import ipaddress
import os
import sys


def _local(address):
    if isinstance(address, (str, bytes)):
        return True  # Unix-domain sockets, never HTTP destinations.
    if not isinstance(address, tuple) or not address:
        return False
    host = address[0]
    if host == 'localhost':
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except (ValueError, TypeError):
        return False


def _guard(event, args):
    if event in {'socket.connect', 'socket.bind'} and not _local(args[1]):
        raise PermissionError('External network access is disabled for local M2 checks.')
    if event == 'socket.getaddrinfo' and not _local((args[0], args[1])):
        raise PermissionError('External DNS is disabled for local M2 checks.')
    if event == 'socket.sendto' and not _local(args[-1]):
        raise PermissionError('External network access is disabled for local M2 checks.')


if os.environ.get('MEMY_M2_OFFLINE') == '1':
    sys.addaudithook(_guard)
