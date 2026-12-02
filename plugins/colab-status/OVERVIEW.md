Shows remaining Google Colab compute units (CU) and active cloud runtimes in the sidebar footer. Open the line to see the balance, CU per hour and runtime list for each account. Hardware details are available for runtimes with a matching colab-ctl lease.

Install and authorize colab-ctl under the Ubuntu user running the Paseo daemon. The plugin reads `colab-ctl status --all --json`. A failed account query keeps the other accounts visible and marks older readings. [colab-ctl setup](https://github.com/ms903/colab/blob/b11f00fb156230b628a12f0b67e48712cd3dd6d3/README.md)

In **Settings → Plugins → Colab Status**, choose a refresh interval of 1, 2 or 5 minutes and optionally show the hourly CU rate in the footer. The default is 1 minute with hourly rates in the detail panel.

The balance bar uses the same colors as the account rows. Recent CU/h readings appear as a sparkline after three sampled minutes. Balance changes follow the system’s reduced-motion setting.
