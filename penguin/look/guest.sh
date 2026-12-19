# Penguin's look, the guest's part (/etc/penguin-look.sh): the desktop's guest script sources it before XFCE starts.
# Kernel command line: penguin.scale=2 (HiDPI: GTK draws at twice the size, xfwm4 uses Penguin-xhdpi), penguin.compositor=1 (xfwm4's
# XRender compositor: shadows under windows, menus and the dock; walios starts xfwm4 with --compositor=off).
export FONTCONFIG_FILE=/etc/fonts/penguin.conf
x=/root/.config/xfce4/xfconf/xfce-perchannel-xml
sc=${PENGUIN_LOOK_SCALE:-$(sed -n 's/.*penguin\.scale=\([0-9]\).*/\1/p' /proc/cmdline)}
if [ "${sc:-1}" -gt 1 ]; then
  sed -i "s/\"WindowScalingFactor\" type=\"int\" value=\"1\"/\"WindowScalingFactor\" type=\"int\" value=\"$sc\"/" $x/xsettings.xml
  sed -i 's/"theme" type="string" value="Penguin"/"theme" type="string" value="Penguin-xhdpi"/' $x/xfwm4.xml
fi
if [ "$PENGUIN_LOOK_COMPOSITOR" = 1 ] || grep -q 'penguin\.compositor=1' /proc/cmdline; then
  sed -i 's/xfwm4 --compositor=off/xfwm4 --compositor=on/' /usr/bin/startxfce4-walios
  sed -i 's|<property name="box_resize"|<property name="use_compositing" type="bool" value="true"/>\n    <property name="box_resize"|' $x/xfwm4.xml
fi
